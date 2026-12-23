
import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../app/config/db.js";
import {
  verifyToken,
  verifyAdmin,
} from "../middleware/authmiddleware.js";

const router = Router();
const categories = db.collection("categories");

// GET: All categories
router.get("/", async (_req, res, next) => {
  try {
    const result = await categories.find().toArray();

    const data = result.map(({ _id, ...category }) => ({
      id: _id.toString(),
      ...category,
    }));

    res.json({ data });
  } catch (error) {
    next(error);
  }
});

// GET: Single category
router.get("/:id", async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid category ID" });
    }

    const result = await categories.findOne({
      _id: new ObjectId(req.params.id),
    });

    if (!result) {
      return res.status(404).json({ message: "Category not found" });
    }

    const { _id, ...category } = result;

    res.json({
      data: { id: _id.toString(), ...category },
    });
  } catch (error) {
    next(error);
  }
});

// POST: Create category (Admin only)
router.post("/", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const { name, slug, description, image } = req.body;

    if (!name || typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ message: "Category name is required" });
    }

    if (image !== undefined && typeof image !== "string") {
      return res.status(400).json({ message: "Invalid image" });
    }

    const category = {
      name: name.trim(),
      ...(slug && { slug }),
      ...(description && { description }),
      ...(image && { image }),
    };

    const result = await categories.insertOne(category);

    res.status(201).json({
      data: { id: result.insertedId.toString(), ...category },
      message: "Category created successfully",
    });
  } catch (error) {
    next(error);
  }
});

// PATCH: Update category (Admin only)
router.patch("/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id)
  ? req.params.id[0]
  : req.params.id;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid category ID" });
    }

    const { name, slug, description, image } = req.body;
    const updateData: Record<string, string> = {};

    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim()) {
        return res.status(400).json({ message: "Invalid category name" });
      }
      updateData.name = name.trim();
    }

    if (slug !== undefined) updateData.slug = slug;
    if (description !== undefined) updateData.description = description;

    if (image !== undefined) {
      if (typeof image !== "string") {
        return res.status(400).json({ message: "Invalid image" });
      }
      updateData.image = image;
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ message: "No valid fields to update" });
    }

    const result = await categories.updateOne(
      { _id: new ObjectId(id) },
      { $set: updateData }
    );

    if (!result.matchedCount) {
      return res.status(404).json({ message: "Category not found" });
    }

    res.json({ message: "Category updated successfully" });
  } catch (error) {
    next(error);
  }
});

// DELETE: Delete category (Admin only)
router.delete("/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id)
  ? req.params.id[0]
  : req.params.id;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid category ID" });
    }

    const result = await categories.deleteOne({
      _id: new ObjectId(id),
    });

    if (!result.deletedCount) {
      return res.status(404).json({ message: "Category not found" });
    }

    res.json({ message: "Category deleted successfully" });
  } catch (error) {
    next(error);
  }
});

export default router;
