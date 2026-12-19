
import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../app/config/db.js";
import {
  verifyToken,
  verifyAdmin,
} from "../middleware/authMiddleware.js";

const router = Router();
const menuCategories = db.collection("menuCategories");

// GET all menu categories - Public
router.get("/", async (req, res, next) => {
  try {
    const categories = await menuCategories
      .find()
      .sort({ name: 1 })
      .toArray();

    res.json({
      data: categories.map(({ _id, ...category }) => ({
        id: _id.toString(),
        ...category,
      })),
    });
  } catch (error) {
    next(error);
  }
});

// GET menu category by ID - Public
router.get("/:id", async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid menu category ID" });
    }

    const category = await menuCategories.findOne({
      _id: new ObjectId(id),
    });

    if (!category) {
      return res.status(404).json({ message: "Menu category not found" });
    }

    const { _id, ...data } = category;

    res.json({
      data: { id: _id.toString(), ...data },
    });
  } catch (error) {
    next(error);
  }
});

// CREATE menu category - Admin
router.post("/", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const { name, description, image, imageAlt, imageFit, slug, href } =
      req.body;

    if (!name || typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ message: "Menu category name is required" });
    }

    if (imageFit && !["cover", "contain"].includes(imageFit)) {
      return res.status(400).json({ message: "Invalid imageFit value" });
    }

    const category = {
      name: name.trim(),
      ...(description !== undefined && { description }),
      ...(image !== undefined && { image }),
      ...(imageAlt !== undefined && { imageAlt }),
      ...(imageFit !== undefined && { imageFit }),
      ...(slug !== undefined && { slug }),
      ...(href !== undefined && { href }),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const result = await menuCategories.insertOne(category);

    res.status(201).json({
      data: { id: result.insertedId.toString(), ...category },
      message: "Menu category created successfully",
    });
  } catch (error) {
    next(error);
  }
});

// UPDATE menu category - Admin
router.patch("/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid menu category ID" });
    }

    const { name, description, image, imageAlt, imageFit, slug, href } =
      req.body;

    if (name !== undefined && (typeof name !== "string" || !name.trim())) {
      return res.status(400).json({ message: "Invalid menu category name" });
    }

    if (imageFit !== undefined && !["cover", "contain"].includes(imageFit)) {
      return res.status(400).json({ message: "Invalid imageFit value" });
    }

    const updates = {
      ...(name !== undefined && { name: name.trim() }),
      ...(description !== undefined && { description }),
      ...(image !== undefined && { image }),
      ...(imageAlt !== undefined && { imageAlt }),
      ...(imageFit !== undefined && { imageFit }),
      ...(slug !== undefined && { slug }),
      ...(href !== undefined && { href }),
      updatedAt: new Date().toISOString(),
    };

    const result = await menuCategories.updateOne(
      { _id: new ObjectId(id) },
      { $set: updates }
    );

    if (!result.matchedCount) {
      return res.status(404).json({ message: "Menu category not found" });
    }

    res.json({ message: "Menu category updated successfully" });
  } catch (error) {
    next(error);
  }
});

// DELETE menu category - Admin
router.delete("/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid menu category ID" });
    }

    const result = await menuCategories.deleteOne({
      _id: new ObjectId(id),
    });

    if (!result.deletedCount) {
      return res.status(404).json({ message: "Menu category not found" });
    }

    res.json({ message: "Menu category deleted successfully" });
  } catch (error) {
    next(error);
  }
});

export default router;
