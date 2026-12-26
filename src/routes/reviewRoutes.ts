
import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../app/config/db.js";
import {
  verifyToken,
  verifyCustomer,
} from "../middleware/authmiddleware.js";

const router = Router();
const reviews = db.collection("reviews");
const bookings = db.collection("bookings");

// GET all reviews - Public
router.get("/", async (req, res, next) => {
  try {
    const result = await reviews
      .find()
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      data: result.map(({ _id, ...review }) => ({
        id: _id.toString(),
        ...review,
      })),
    });
  } catch (error) {
    next(error);
  }
});

// GET review by ID - Public
router.get("/:id", async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid review ID" });
    }

    const review = await reviews.findOne({ _id: new ObjectId(id) });

    if (!review) {
      return res.status(404).json({ message: "Review not found" });
    }

    const { _id, ...data } = review;

    res.json({
      data: { id: _id.toString(), ...data },
    });
  } catch (error) {
    next(error);
  }
});

// CREATE review - Customer
router.post("/", verifyToken, verifyCustomer, async (req, res, next) => {
  try {
    const { bookingId, packageId, rating, comment } = req.body;
    const customerId = req.user!.id;

    if (!bookingId || !ObjectId.isValid(bookingId)) {
      return res.status(400).json({ message: "Valid bookingId is required" });
    }

    if (!packageId || !ObjectId.isValid(packageId)) {
      return res.status(400).json({ message: "Valid packageId is required" });
    }

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({
        message: "Rating must be an integer between 1 and 5",
      });
    }

    if (comment !== undefined && typeof comment !== "string") {
      return res.status(400).json({ message: "Invalid comment" });
    }

    const booking = await bookings.findOne({
      _id: new ObjectId(bookingId),
      customerId,
    });

    if (!booking) {
      return res.status(403).json({
        message: "You can only review your own bookings",
      });
    }

    if (booking.packageId !== packageId) {
      return res.status(400).json({
        message: "packageId does not match the booking",
      });
    }

    if (booking.status !== "completed") {
      return res.status(403).json({
        message: "You can only review bookings with a completed event",
      });
    }

    if (booking.paymentStatus !== "paid") {
      return res.status(403).json({
        message: "You can only review bookings after the payment is completed",
      });
    }

    const existingReview = await reviews.findOne({ bookingId });

    if (existingReview) {
      return res.status(409).json({
        message: "You have already reviewed this booking",
      });
    }

    const review = {
      bookingId,
      packageId,
      customerId,
      rating,
      ...(comment !== undefined && { comment: comment.trim() }),
      createdAt: new Date().toISOString(),
    };

    let result;
    try {
      result = await reviews.insertOne(review);
    } catch (error) {
      // Unique index on bookingId: a concurrent request already created it.
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: number }).code === 11000
      ) {
        return res.status(409).json({
          message: "You have already reviewed this booking",
        });
      }
      throw error;
    }

    res.status(201).json({
      data: { id: result.insertedId.toString(), ...review },
      message: "Review created successfully",
    });
  } catch (error) {
    next(error);
  }
});

// UPDATE own review - Customer
router.patch("/:id", verifyToken, verifyCustomer, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid review ID" });
    }

    const { rating, comment } = req.body;

    if (rating === undefined && comment === undefined) {
      return res.status(400).json({ message: "Nothing to update" });
    }

    if (
      rating !== undefined &&
      (!Number.isInteger(rating) || rating < 1 || rating > 5)
    ) {
      return res.status(400).json({
        message: "Rating must be an integer between 1 and 5",
      });
    }

    if (comment !== undefined && typeof comment !== "string") {
      return res.status(400).json({ message: "Invalid comment" });
    }

    const updates = {
      ...(rating !== undefined && { rating }),
      ...(comment !== undefined && { comment: comment.trim() }),
    };

    const result = await reviews.updateOne(
      {
        _id: new ObjectId(id),
        customerId: req.user!.id,
      },
      { $set: updates }
    );

    if (!result.matchedCount) {
      return res.status(404).json({
        message: "Review not found or you do not own this review",
      });
    }

    res.json({ message: "Review updated successfully" });
  } catch (error) {
    next(error);
  }
});

// DELETE own review - Customer / Admin
router.delete("/:id", verifyToken, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id)
      ? req.params.id[0]
      : req.params.id;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid review ID" });
    }

    const isAdmin = req.user!.role === "admin";

    const filter = isAdmin
      ? { _id: new ObjectId(id) }
      : {
          _id: new ObjectId(id),
          customerId: req.user!.id,
        };

    const result = await reviews.deleteOne(filter);

    if (!result.deletedCount) {
      return res.status(404).json({
        message: "Review not found or you do not have permission",
      });
    }

    res.json({ message: "Review deleted successfully" });
  } catch (error) {
    next(error);
  }
});

export default router;
