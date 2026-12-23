
import { Router } from "express";
import { db } from "../app/config/db.js";
import { verifyToken, verifyAdmin } from "../middleware/authmiddleware.js";

const router = Router();

const users = db.collection("user");

const ROLES = ["customer", "manager", "admin"];

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// GET: List users (Admin only)
// Query: ?role=customer|manager|admin and ?search=<name or email> (both optional)
router.get("/", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const { role, search } = req.query;

    const filter: Record<string, unknown> = {};

    if (role !== undefined) {
      if (typeof role !== "string" || !ROLES.includes(role)) {
        return res.status(400).json({ message: "Invalid role filter" });
      }

      filter.role = role;
    }

    if (search !== undefined) {
      if (typeof search !== "string" || !search.trim()) {
        return res.status(400).json({ message: "Invalid search query" });
      }

      const pattern = new RegExp(escapeRegex(search.trim()), "i");
      filter.$or = [{ name: pattern }, { email: pattern }];
    }

    const result = await users
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      data: result.map((user) => ({
        id: user._id.toString(),
        name: typeof user.name === "string" ? user.name : "",
        email: typeof user.email === "string" ? user.email : "",
        role: typeof user.role === "string" ? user.role : "customer",
        image: typeof user.image === "string" ? user.image : null,
        createdAt: user.createdAt ?? null,
      })),
    });
  } catch (error) {
    next(error);
  }
});

export default router;
