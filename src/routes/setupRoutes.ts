import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../app/config/db.js";
import { verifyToken, verifyAdmin } from "../middleware/authmiddleware.js";

const router = Router();

const users = db.collection("user");
const managerApplications = db.collection("managerApplications");
const categories = db.collection("categories");
const packages = db.collection("packages");

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const CATEGORIES = [
  {
    name: "Wedding",
    slug: "wedding",
    description: "Packages built for wedding receptions and wedding buffets.",
  },
  {
    name: "Birthday",
    slug: "birthday",
    description: "Packages for birthday parties and casual celebrations.",
  },
  {
    name: "Corporate",
    slug: "corporate",
    description: "Packages for office events, conferences and corporate buffets.",
  },
  {
    name: "Family",
    slug: "family",
    description: "Packages for family gatherings and traditional feasts.",
  },
] as const;

type SeedMenuItem = {
  id: string;
  name: string;
  category: string;
};

type PackageSeed = {
  name: string;
  description: string;
  categoryName: (typeof CATEGORIES)[number]["name"];
  pricePerPerson: number;
  minimumGuests: number;
  image: string;
  menuItems: SeedMenuItem[];
};

// Prices below are manager-proposed only. Every seeded record is written
// with status "draft" so nothing is published or bookable until an admin
// explicitly publishes it after the price is confirmed.
const PACKAGE_SEEDS: PackageSeed[] = [
  {
    name: "Premium Wedding Package",
    description:
      "A complete wedding buffet for your reception, served with a minimum of 50 guests. " +
      "The spread pairs slow-cooked beef korma and chicken roast with fragrant chicken biryani, " +
      "finished with fresh salad, raita, dessert and soft drinks.",
    categoryName: "Wedding",
    pricePerPerson: 1200,
    minimumGuests: 50,
    image: "https://i.ibb.co/JWN5n2b2/caterpro-corporate-reference.jpg",
    menuItems: [
      { id: "chicken-biryani", name: "Chicken Biryani", category: "Main" },
      { id: "chicken-roast", name: "Chicken Roast", category: "Main" },
      { id: "beef-korma", name: "Beef Korma", category: "Main" },
      { id: "fresh-salad", name: "Fresh Salad", category: "Sides" },
      { id: "raita", name: "Raita", category: "Sides" },
      { id: "dessert", name: "Dessert", category: "Dessert" },
      { id: "soft-drinks", name: "Soft Drinks", category: "Beverages" },
    ],
  },
  {
    name: "Delight Birthday Package",
    description:
      "A lively birthday spread for a minimum of 30 guests, built around chicken fried rice " +
      "and crispy fried chicken with a table of snacks, a birthday cake and fresh juice.",
    categoryName: "Birthday",
    pricePerPerson: 900,
    minimumGuests: 30,
    image: "https://i.ibb.co/gMfcW7MR/caterpro-birthday-reference.jpg",
    menuItems: [
      { id: "chicken-fried-rice", name: "Chicken Fried Rice", category: "Main" },
      { id: "fried-chicken", name: "Fried Chicken", category: "Main" },
      { id: "snacks", name: "Snacks", category: "Sides" },
      { id: "cake", name: "Cake", category: "Dessert" },
      { id: "juice", name: "Juice", category: "Beverages" },
    ],
  },
  {
    name: "Corporate Event Package",
    description:
      "A professional buffet for corporate events with a minimum of 40 guests. " +
      "Fried rice and grilled chicken lead the menu, served with mixed vegetables, " +
      "fresh salad, dessert and drinks.",
    categoryName: "Corporate",
    pricePerPerson: 1000,
    minimumGuests: 40,
    image: "https://i.ibb.co/27V6ht7V/caterpro-wedding-reference.jpg",
    menuItems: [
      { id: "fried-rice", name: "Fried Rice", category: "Main" },
      { id: "grilled-chicken", name: "Grilled Chicken", category: "Main" },
      { id: "mixed-vegetables", name: "Mixed Vegetables", category: "Sides" },
      { id: "fresh-salad", name: "Fresh Salad", category: "Sides" },
      { id: "dessert", name: "Dessert", category: "Dessert" },
      { id: "drinks", name: "Drinks", category: "Beverages" },
    ],
  },
  {
    name: "Family Gathering Package",
    description:
      "A traditional family feast for a minimum of 20 guests: biryani and beef curry " +
      "with chicken kebab, fresh salad, borhani and dessert for the whole family.",
    categoryName: "Family",
    pricePerPerson: 1100,
    minimumGuests: 20,
    image: "https://i.ibb.co/sJwp5Yx2/caterpro-family-reference.jpg",
    menuItems: [
      { id: "biryani", name: "Biryani", category: "Main" },
      { id: "beef-curry", name: "Beef Curry", category: "Main" },
      { id: "chicken-kebab", name: "Chicken Kebab", category: "Main" },
      { id: "fresh-salad", name: "Fresh Salad", category: "Sides" },
      { id: "borhani", name: "Borhani", category: "Beverages" },
      { id: "dessert", name: "Dessert", category: "Dessert" },
    ],
  },
];

// POST: Admin-only, idempotent setup. Verifies the target manager, ensures
// the four categories exist and seeds the four unpublished draft packages.
router.post(
  "/package-drafts",
  verifyToken,
  verifyAdmin,
  async (req, res, next) => {
    try {
      const body = req.body ?? {};

      if (typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ message: "Invalid request body" });
      }

      const { managerEmail, syncManagerRole } = body as {
        managerEmail?: unknown;
        syncManagerRole?: unknown;
      };

      if (
        typeof managerEmail !== "string" ||
        !EMAIL_PATTERN.test(managerEmail.trim())
      ) {
        return res
          .status(400)
          .json({ message: "A valid manager email is required" });
      }

      if (
        syncManagerRole !== undefined &&
        typeof syncManagerRole !== "boolean"
      ) {
        return res.status(400).json({ message: "Invalid syncManagerRole" });
      }

      const email = managerEmail.trim();

      // 1. The exact account must already exist; never create users here.
      const managerUser = await users.findOne({
        email: { $regex: `^${escapeRegex(email)}$`, $options: "i" },
      });

      if (!managerUser) {
        return res.status(409).json({
          message:
            "No account exists for this email. The user must register through the normal signup page; nothing was changed.",
        });
      }

      const userId = managerUser._id;
      const userIdString = userId.toString();
      const currentRole =
        typeof managerUser.role === "string" && managerUser.role
          ? managerUser.role
          : "customer";

      if (currentRole === "admin") {
        return res.status(400).json({
          message:
            "This account has the admin role. Choose a manager account; nothing was changed.",
        });
      }

      // 2. The approved application must belong to this exact user.
      const approvedApplication = await managerApplications.findOne({
        status: "approved",
        $or: [{ applicantId: userIdString }, { applicantId: userId }],
      });

      // 3. Role synchronization is explicit and admin-authorized only.
      let role = currentRole;
      let roleSynced = false;

      if (role !== "manager") {
        if (!approvedApplication) {
          return res.status(409).json({
            message:
              "No approved manager application is linked to this account. Review it under Manager Applications first; nothing was changed.",
          });
        }

        if (syncManagerRole !== true) {
          return res.status(409).json({
            message: `The account role is "${currentRole}" but an approved application exists for this exact user. Re-run with syncManagerRole: true to synchronize the role explicitly; nothing was changed.`,
          });
        }

        const promotion = await users.updateOne(
          { _id: userId, role: { $ne: "admin" } },
          { $set: { role: "manager", updatedAt: new Date() } }
        );

        if (!promotion.matchedCount) {
          return res.status(409).json({
            message: "The manager role could not be synchronized; nothing else was changed.",
          });
        }

        roleSynced = true;
        role = "manager";
      }

      if (!approvedApplication) {
        return res.status(409).json({
          message:
            "No approved manager application is linked to this account; nothing was changed.",
        });
      }

      // 4. Categories: create only the missing ones.
      const createdCategories: string[] = [];
      const existingCategories: string[] = [];
      const categoryIds: Record<string, string> = {};

      for (const category of CATEGORIES) {
        const existing = await categories.findOne({
          name: {
            $regex: `^${escapeRegex(category.name)}$`,
            $options: "i",
          },
        });

        if (existing) {
          existingCategories.push(category.name);
          categoryIds[category.name] = existing._id.toString();
          continue;
        }

        const result = await categories.insertOne({
          name: category.name,
          slug: category.slug,
          description: category.description,
        });

        createdCategories.push(category.name);
        categoryIds[category.name] = result.insertedId.toString();
      }

      // 5. Draft packages: created only when no matching record exists.
      const createdPackages: { id: string; name: string }[] = [];
      const existingPackages: { id: string; name: string; status: string }[] =
        [];

      for (const seed of PACKAGE_SEEDS) {
        const duplicate = await packages.findOne({
          $or: [
            {
              name: {
                $regex: `^${escapeRegex(seed.name)}$`,
                $options: "i",
              },
            },
            { image: seed.image },
          ],
        });

        if (duplicate) {
          existingPackages.push({
            id: duplicate._id.toString(),
            name:
              typeof duplicate.name === "string" ? duplicate.name : seed.name,
            status:
              typeof duplicate.status === "string" ? duplicate.status : "published",
          });
          continue;
        }

        const now = new Date().toISOString();

        const newPackage = {
          name: seed.name,
          description: seed.description,
          categoryId: categoryIds[seed.categoryName],
          pricePerPerson: seed.pricePerPerson,
          minimumGuests: seed.minimumGuests,
          image: seed.image,
          images: [seed.image],
          menuItems: seed.menuItems,
          // Proposed prices are not confirmed: keep every record unpublished.
          status: "draft",
          manager: {
            id: userIdString,
            name:
              typeof managerUser.name === "string" ? managerUser.name : email,
            ...(typeof managerUser.image === "string" && managerUser.image
              ? { image: managerUser.image }
              : {}),
            email,
          },
          createdAt: now,
          updatedAt: now,
        };

        const result = await packages.insertOne(newPackage);

        createdPackages.push({
          id: result.insertedId.toString(),
          name: seed.name,
        });
      }

      res.status(createdCategories.length || createdPackages.length ? 201 : 200).json({
        data: {
          manager: {
            id: userIdString,
            email,
            name:
              typeof managerUser.name === "string" ? managerUser.name : email,
            role,
            roleSynced,
          },
          approvedApplicationId: approvedApplication._id.toString(),
          categories: {
            created: createdCategories,
            existing: existingCategories,
          },
          packages: {
            created: createdPackages,
            existing: existingPackages,
          },
          draftsHiddenFromPublic: true,
          bookingsBlockedUntilPublished: true,
        },
        message:
          createdPackages.length > 0
            ? `Created ${createdPackages.length} draft package(s); drafts stay hidden until published.`
            : "All four draft packages already exist; nothing was duplicated.",
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
