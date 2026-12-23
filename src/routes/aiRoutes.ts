
import { Router } from "express";
import { db } from "../app/config/db.js";

const router = Router();

const packages = db.collection("packages");
const categories = db.collection("categories");

const GEMINI_MODEL = "gemini-3.8-flash";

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
      packages.find({}).sort({ createdAt: -1 }).limit(30).toArray(),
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

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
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
            maxOutputTokens: 350,
          },
        }),
        signal: AbortSignal.timeout(30000),
      },
    );

    const result = await response.json();

    if (!response.ok) {
      console.error("Gemini API error:", result.error?.message);

      return res.status(502).json({
        message: "AI is temporarily unavailable. Please try again.",
      });
    }

    const answer =
      result.candidates?.[0]?.content?.parts
        ?.map((part: { text?: string }) => part.text ?? "")
        .join("")
        .trim();

    if (!answer) {
      return res.status(502).json({
        message: "AI could not generate a response. Please try again.",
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
