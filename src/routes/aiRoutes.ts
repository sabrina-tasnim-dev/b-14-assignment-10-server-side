
import { Router } from "express";
import { db } from "../app/config/db.js";

const router = Router();

const packages = db.collection("packages");
const categories = db.collection("categories");

// Tried in order. `gemini-3.8-flash` answers generateContent with a persistent
// 503 "high demand" (and occasionally stalls past the client timeout), which
// surfaced as the generic 500 the UI showed. These models answer reliably and
// keep output tokens low.
const GEMINI_MODELS = ["gemini-3.1-flash-lite", "gemini-3.5-flash"];
const GEMINI_TIMEOUT_MS = 25_000;

router.post("/chat", async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(500).json({
        message: "AI service is not configured.",
      });
    }

    const { message, budget, guestCount } = req.body ?? {};

    if (
      typeof message !== "string" ||
      !message.trim() ||
      message.length > 500
    ) {
      return res.status(400).json({
        message: "Please enter a valid message (maximum 500 characters).",
      });
    }

    const validBudget =
      typeof budget === "number" && Number.isFinite(budget) && budget > 0
        ? budget
        : null;

    const validGuests =
      Number.isInteger(guestCount) && guestCount > 0
        ? guestCount
        : null;

    const [packageData, categoryData] = await Promise.all([
      // Unpublished drafts must never be recommended by the public assistant.
      packages
        .find({ status: { $ne: "draft" } })
        .sort({ createdAt: -1 })
        .limit(30)
        .toArray(),
      categories.find({}).toArray(),
    ]);

    const categoryMap = new Map(
      categoryData.map((category) => [
        category._id.toString(),
        category.name,
      ]),
    );

    const availablePackages = packageData.map((pkg) => ({
      name: pkg.name,
      description: pkg.description,
      category: categoryMap.get(pkg.categoryId) ?? "Other",
      pricePerPerson: pkg.pricePerPerson,
      minimumGuests: pkg.minimumGuests ?? 1,
      menuItems: Array.isArray(pkg.menuItems)
        ? pkg.menuItems.map((item: any) => ({
            name: item.name,
            description: item.description ?? "",
            category: item.category ?? "",
          }))
        : [],
    }));

    let matchingPackages = availablePackages;

    if (validBudget !== null && validGuests !== null) {
      matchingPackages = availablePackages
        .filter(
          (pkg) =>
            pkg.minimumGuests <= validGuests &&
            pkg.pricePerPerson * validGuests <= validBudget,
        )
        .sort(
          (a, b) => b.pricePerPerson - a.pricePerPerson,
        );

      if (matchingPackages.length === 0) {
        matchingPackages = availablePackages
          .filter((pkg) => pkg.minimumGuests <= validGuests)
          .sort((a, b) => a.pricePerPerson - b.pricePerPerson)
          .slice(0, 5);
      }
    }

    const prompt = `
You are CaterPro Assistant, a helpful catering assistant.

Answer in the same language as the customer's question.

RULES:
- Only answer questions related to CaterPro catering services.
- Use only the supplied real package, category and menu data.
- Never invent package names, menu items or prices.
- Recommend the best available package/menu based on customer needs.
- If budget and guest count are provided, compare total cost:
  pricePerPerson × guestCount.
- Check minimumGuests before recommending.
- Stay within the customer's total budget.
- Show estimated total cost and remaining budget.
- If no suitable option exists, explain honestly.
- Keep answers under 200 words. Never cut a sentence short.
- You cannot create bookings, accept payments or modify data.
- Do not reveal private customer information.
- Keep answers friendly, clear and concise.

CUSTOMER QUESTION:
${message.trim()}

BUDGET:
${validBudget ?? "Not provided"}

GUEST COUNT:
${validGuests ?? "Not provided"}

REAL CATERPRO PACKAGE DATA:
${JSON.stringify(matchingPackages)}

Give the most suitable recommendation and alternatives when available.
`;

    const askGemini = async (model: string) => {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            contents: [
              {
                parts: [{ text: prompt }],
              },
            ],
            generationConfig: {
              temperature: 0.3,
              // Thinking tokens count against maxOutputTokens, which is what
              // truncated answers to a single greeting. Disable thinking and
              // give the visible answer its own budget.
              maxOutputTokens: 1024,
              thinkingConfig: { thinkingBudget: 0 },
            },
          }),
          signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
        },
      );

      // A 503 or empty body must not blow up JSON parsing here — it is a
      // normal, retryable condition, not an unhandled exception.
      const result = await response.json().catch(() => null);

      if (!response.ok) {
        console.error(
          `Gemini API error (${model}):`,
          result?.error?.message ?? response.status,
        );
        return null;
      }

      return (
        result?.candidates?.[0]?.content?.parts
          ?.map((part: { text?: string }) => part.text ?? "")
          .join("")
          .trim() || null
      );
    };

    let answer: string | null = null;

    for (const model of GEMINI_MODELS) {
      try {
        answer = await askGemini(model);
      } catch (error) {
        console.error(
          `Gemini request failed (${model}):`,
          error instanceof Error ? error.message : error,
        );
      }

      if (answer) break;
    }

    if (!answer) {
      return res.status(502).json({
        message: "AI is temporarily unavailable. Please try again.",
      });
    }

    return res.json({
      success: true,
      answer,
    });
  } catch (error) {
    console.error("AI Assistant error:", error);

    return res.status(500).json({
      message: "Something went wrong. Please try again.",
    });
  }
});

export default router;
