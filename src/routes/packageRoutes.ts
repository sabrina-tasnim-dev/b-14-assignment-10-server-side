import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../app/config/db.js";
import {
  verifyToken,
  verifyRole,
  optionalVerifyToken,
} from "../middleware/authmiddleware.js";

const router = Router();

const packages = db.collection("packages");
const categories = db.collection("categories");

const verifyPackageManager = verifyRole("manager", "admin");

// GET: All packages (managers only receive their own packages)
router.get("/", optionalVerifyToken, async (req, res, next) => {
  try {
    const filter =
      req.user?.role === "manager"
        ? { "manager.id": req.user.id }
        : {};

    const result = await packages
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    const data = result.map(({ _id, ...item }) => ({
      id: _id.toString(),
      ...item,
    }));

    res.json({ data });
  } catch (error) {
    next(error);
  }
});

// GET: Single package (managers can only view their own packages)
router.get("/:id", optionalVerifyToken, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!id || !ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid package ID" });
    }

    const result = await packages.findOne({ _id: new ObjectId(id) });

    if (!result) {
      return res.status(404).json({ message: "Package not found" });
    }

    if (
      req.user?.role === "manager" &&
      result.manager?.id !== req.user.id
    ) {
      return res.status(403).json({
        message: "You can only view your own packages",
      });
    }

    const { _id, ...item } = result;

    res.json({
      data: { id: _id.toString(), ...item },
    });
  } catch (error) {
    next(error);
  }
});

// POST: Create package
router.post(
  "/",
  verifyToken,
  verifyPackageManager,
  async (req, res, next) => {
    try {
      const body = req.body ?? {};

      if (typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ message: "Invalid request body" });
      }

      const {
        name,
        description,
        categoryId,
        pricePerPerson,
        minimumGuests,
        image,
        images,
        menuItems,
        isFeatured,
      } = body;

      if (
        typeof name !== "string" ||
        !name.trim() ||
        typeof description !== "string" ||
        !description.trim() ||
        typeof categoryId !== "string" ||
        !ObjectId.isValid(categoryId) ||
        typeof pricePerPerson !== "number" ||
        !Number.isFinite(pricePerPerson) ||
        pricePerPerson <= 0
      ) {
        return res.status(400).json({
          message: "Please provide valid package information",
        });
      }

      const category = await categories.findOne({
        _id: new ObjectId(categoryId),
      });

      if (!category) {
        return res.status(400).json({ message: "Category not found" });
      }

      if (
        minimumGuests !== undefined &&
        (!Number.isInteger(minimumGuests) || minimumGuests < 1)
      ) {
        return res.status(400).json({ message: "Invalid minimum guests" });
      }

      if (image !== undefined && typeof image !== "string") {
        return res.status(400).json({ message: "Invalid image" });
      }

      if (
        images !== undefined &&
        (!Array.isArray(images) ||
          !images.every((item: unknown) => typeof item === "string"))
      ) {
        return res.status(400).json({ message: "Invalid images" });
      }

      if (
        menuItems !== undefined &&
        (!Array.isArray(menuItems) ||
          !menuItems.every(
            (item: any) =>
              item &&
              typeof item.name === "string" &&
              (item.description === undefined ||
                typeof item.description === "string") &&
              (item.image === undefined ||
                item.image === null ||
                typeof item.image === "string") &&
              (item.imageAlt === undefined ||
                typeof item.imageAlt === "string") &&
              (item.category === undefined ||
                typeof item.category === "string"),
          ))
      ) {
        return res.status(400).json({ message: "Invalid menu items" });
      }

      if (isFeatured !== undefined && typeof isFeatured !== "boolean") {
        return res.status(400).json({ message: "Invalid featured status" });
      }

      const now = new Date().toISOString();

      const newPackage = {
        name: name.trim(),
        description: description.trim(),
        categoryId,
        pricePerPerson,
        ...(minimumGuests !== undefined && { minimumGuests }),
        ...(image !== undefined && { image }),
        ...(images !== undefined && { images }),
        ...(menuItems !== undefined && { menuItems }),
        ...(isFeatured !== undefined && { isFeatured }),
        manager: {
          id: req.user!.id,
          name: req.user!.name,
          ...(req.user!.image && { image: req.user!.image }),
          ...(req.user!.email && { email: req.user!.email }),
        },
        createdAt: now,
        updatedAt: now,
      };

      const result = await packages.insertOne(newPackage);

      res.status(201).json({
        data: {
          id: result.insertedId.toString(),
          ...newPackage,
        },
        message: "Package created successfully",
      });
    } catch (error) {
      next(error);
    }
  },
);

// PATCH: Update package
router.patch(
  "/:id",
  verifyToken,
  verifyPackageManager,
  async (req, res, next) => {
    try {
      const id = Array.isArray(req.params.id)
        ? req.params.id[0]
        : req.params.id;

      if (!id || !ObjectId.isValid(id)) {
        return res.status(400).json({ message: "Invalid package ID" });
      }

      const existingPackage = await packages.findOne({
        _id: new ObjectId(id),
      });

      if (!existingPackage) {
        return res.status(404).json({ message: "Package not found" });
      }

      if (
        req.user!.role !== "admin" &&
        existingPackage.manager?.id !== req.user!.id
      ) {
        return res.status(403).json({
          message: "You can only update your own packages",
        });
      }

      const body = req.body ?? {};

      if (typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ message: "Invalid request body" });
      }

      const {
        name,
        description,
        categoryId,
        pricePerPerson,
        minimumGuests,
        image,
        images,
        menuItems,
        isFeatured,
      } = body;

      const updateData: Record<string, unknown> = {};

      if (name !== undefined) {
        if (typeof name !== "string" || !name.trim()) {
          return res.status(400).json({ message: "Invalid package name" });
        }
        updateData.name = name.trim();
      }

      if (description !== undefined) {
        if (typeof description !== "string" || !description.trim()) {
          return res.status(400).json({ message: "Invalid description" });
        }
        updateData.description = description.trim();
      }

      if (categoryId !== undefined) {
        if (
          typeof categoryId !== "string" ||
          !ObjectId.isValid(categoryId)
        ) {
          return res.status(400).json({ message: "Invalid category ID" });
        }

        const category = await categories.findOne({
          _id: new ObjectId(categoryId),
        });

        if (!category) {
          return res.status(400).json({ message: "Category not found" });
        }

        updateData.categoryId = categoryId;
      }

      if (pricePerPerson !== undefined) {
        if (
          typeof pricePerPerson !== "number" ||
          !Number.isFinite(pricePerPerson) ||
          pricePerPerson <= 0
        ) {
          return res.status(400).json({ message: "Invalid price" });
        }
        updateData.pricePerPerson = pricePerPerson;
      }

      if (minimumGuests !== undefined) {
        if (!Number.isInteger(minimumGuests) || minimumGuests < 1) {
          return res.status(400).json({ message: "Invalid minimum guests" });
        }
        updateData.minimumGuests = minimumGuests;
      }

      if (image !== undefined) {
        if (typeof image !== "string") {
          return res.status(400).json({ message: "Invalid image" });
        }
        updateData.image = image;
      }

      if (images !== undefined) {
        if (
          !Array.isArray(images) ||
          !images.every((item: unknown) => typeof item === "string")
        ) {
          return res.status(400).json({ message: "Invalid images" });
        }
        updateData.images = images;
      }

      if (menuItems !== undefined) {
        if (!Array.isArray(menuItems)) {
          return res.status(400).json({ message: "Invalid menu items" });
        }
        updateData.menuItems = menuItems;
      }

      if (isFeatured !== undefined) {
        if (typeof isFeatured !== "boolean") {
          return res.status(400).json({ message: "Invalid featured status" });
        }
        updateData.isFeatured = isFeatured;
      }

      if (Object.keys(updateData).length === 0) {
        return res.status(400).json({ message: "No valid fields to update" });
      }

      updateData.updatedAt = new Date().toISOString();

      await packages.updateOne(
        { _id: new ObjectId(id) },
        { $set: updateData },
      );

      const updatedPackage = await packages.findOne({
        _id: new ObjectId(id),
      });

      if (!updatedPackage) {
        return res.status(404).json({ message: "Package not found" });
      }

      const { _id, ...item } = updatedPackage;

      res.json({
        data: { id: _id.toString(), ...item },
        message: "Package updated successfully",
      });
    } catch (error) {
      next(error);
    }
  },
);

// DELETE: Delete package
router.delete(
  "/:id",
  verifyToken,
  verifyPackageManager,
  async (req, res, next) => {
    try {
      const id = Array.isArray(req.params.id)
        ? req.params.id[0]
        : req.params.id;

      if (!id || !ObjectId.isValid(id)) {
        return res.status(400).json({ message: "Invalid package ID" });
      }

      const existingPackage = await packages.findOne({
        _id: new ObjectId(id),
      });

      if (!existingPackage) {
        return res.status(404).json({ message: "Package not found" });
      }

      if (
        req.user!.role !== "admin" &&
        existingPackage.manager?.id !== req.user!.id
      ) {
        return res.status(403).json({
          message: "You can only delete your own packages",
        });
      }

      await packages.deleteOne({ _id: new ObjectId(id) });

      res.json({ message: "Package deleted successfully" });
    } catch (error) {
      next(error);
    }
  },
);

export default router;