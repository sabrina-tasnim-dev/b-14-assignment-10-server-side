
import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../app/config/db.js";
import {
  verifyToken,
  verifyRole,
} from "../middleware/authmiddleware.js";

const router = Router();

const bookings = db.collection("bookings");
const packages = db.collection("packages");

const verifyCustomer = verifyRole("customer");
const verifyBookingManager = verifyRole("manager", "admin");

const getId = (value: string | string[]) =>
  Array.isArray(value) ? value[0] : value;

// GET: All bookings (role-based)
router.get("/", verifyToken, async (req, res, next) => {
  try {
    let filter = {};

    if (req.user!.role === "customer") {
      filter = { customerId: req.user!.id };
    } else if (req.user!.role === "manager") {
      const managerPackages = await packages
        .find({ "manager.id": req.user!.id })
        .project({ _id: 1 })
        .toArray();

      const packageIds = managerPackages.map((item) =>
        item._id.toString()
      );

      filter = { packageId: { $in: packageIds } };
    } else if (req.user!.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const result = await bookings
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

// GET: Single booking
router.get("/:id", verifyToken, async (req, res, next) => {
  try {
    const id = getId(req.params.id);

    if (!id || !ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid booking ID" });
    }

    const booking = await bookings.findOne({
      _id: new ObjectId(id),
    });

    if (!booking) {
      return res.status(404).json({ message: "Booking not found" });
    }

    if (req.user!.role === "customer") {
      if (booking.customerId !== req.user!.id) {
        return res.status(403).json({ message: "Access denied" });
      }
    } else if (req.user!.role === "manager") {
      const managerPackage = await packages.findOne({
        _id: new ObjectId(booking.packageId),
        "manager.id": req.user!.id,
      });

      if (!managerPackage) {
        return res.status(403).json({ message: "Access denied" });
      }
    } else if (req.user!.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const { _id, ...item } = booking;

    res.json({
      data: { id: _id.toString(), ...item },
    });
  } catch (error) {
    next(error);
  }
});

// POST: Create booking (Customer only)
router.post("/", verifyToken, verifyCustomer, async (req, res, next) => {
  try {
    const {
      packageId,
      eventDate,
      location,
      guestCount,
      specialRequirements,
    } = req.body;

    if (
      typeof packageId !== "string" ||
      !ObjectId.isValid(packageId) ||
      typeof eventDate !== "string" ||
      !eventDate ||
      Number.isNaN(Date.parse(eventDate)) ||
      typeof location !== "string" ||
      !location.trim() ||
      !Number.isInteger(guestCount) ||
      guestCount < 1 ||
      (specialRequirements !== undefined &&
        typeof specialRequirements !== "string")
    ) {
      return res.status(400).json({
        message: "Please provide valid booking information",
      });
    }

    const selectedPackage = await packages.findOne({
      _id: new ObjectId(packageId),
    });

    if (!selectedPackage) {
      return res.status(404).json({ message: "Package not found" });
    }

    // Drafts are unpublished: customers must not be able to book them.
    if (selectedPackage.status === "draft") {
      return res.status(404).json({ message: "Package not found" });
    }

    if (
      selectedPackage.minimumGuests &&
      guestCount < selectedPackage.minimumGuests
    ) {
      return res.status(400).json({
        message: `Minimum guests required: ${selectedPackage.minimumGuests}`,
      });
    }

    const now = new Date().toISOString();

    const newBooking = {
      packageId,
      customerId: req.user!.id,
      eventDate,
      location: location.trim(),
      guestCount,
      ...(specialRequirements !== undefined && {
        specialRequirements,
      }),
      status: "pending",
      paymentStatus: "unpaid",
      totalPrice: selectedPackage.pricePerPerson * guestCount,
      createdAt: now,
      updatedAt: now,
    };

    const result = await bookings.insertOne(newBooking);

    res.status(201).json({
      data: {
        id: result.insertedId.toString(),
        ...newBooking,
      },
      message: "Booking created successfully",
    });
  } catch (error) {
    next(error);
  }
});

// PATCH: Update booking
router.patch("/:id", verifyToken, async (req, res, next) => {
  try {
    const id = getId(req.params.id);

    if (!id || !ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid booking ID" });
    }

    const booking = await bookings.findOne({
      _id: new ObjectId(id),
    });

    if (!booking) {
      return res.status(404).json({ message: "Booking not found" });
    }

    const role = req.user!.role;
    const userId = req.user!.id;

    const isCustomer = role === "customer";
    const isManager = role === "manager";
    const isAdmin = role === "admin";

    if (!isCustomer && !isManager && !isAdmin) {
      return res.status(403).json({ message: "Access denied" });
    }

    if (isCustomer && booking.customerId !== userId) {
      return res.status(403).json({ message: "Access denied" });
    }

    if (isManager) {
      const managerPackage = await packages.findOne({
        _id: new ObjectId(booking.packageId),
        "manager.id": userId,
      });

      if (!managerPackage) {
        return res.status(403).json({ message: "Access denied" });
      }
    }

    const updateData: Record<string, unknown> = {};
    const { status, eventDate, location, guestCount, specialRequirements } =
      req.body;

    if (isCustomer) {
      if (booking.status !== "pending") {
        return res.status(400).json({
          message: "Only pending bookings can be edited",
        });
      }

      if (status !== undefined && status !== "cancelled") {
        return res.status(400).json({
          message: "Customers can only cancel bookings",
        });
      }

      if (eventDate !== undefined) {
        if (
          typeof eventDate !== "string" ||
          !eventDate ||
          Number.isNaN(Date.parse(eventDate))
        ) {
          return res.status(400).json({ message: "Invalid event date" });
        }
        updateData.eventDate = eventDate;
      }

      if (location !== undefined) {
        if (typeof location !== "string" || !location.trim()) {
          return res.status(400).json({ message: "Invalid location" });
        }
        updateData.location = location.trim();
      }

      if (guestCount !== undefined) {
        if (!Number.isInteger(guestCount) || guestCount < 1) {
          return res.status(400).json({ message: "Invalid guest count" });
        }

        const selectedPackage = await packages.findOne({
          _id: new ObjectId(booking.packageId),
        });

        if (!selectedPackage) {
          return res.status(404).json({ message: "Package not found" });
        }

        if (
          selectedPackage.minimumGuests &&
          guestCount < selectedPackage.minimumGuests
        ) {
          return res.status(400).json({
            message: "Guest count is below package minimum",
          });
        }

        updateData.guestCount = guestCount;
        updateData.totalPrice =
          selectedPackage.pricePerPerson * guestCount;
      }

      if (specialRequirements !== undefined) {
        if (typeof specialRequirements !== "string") {
          return res.status(400).json({
            message: "Invalid special requirements",
          });
        }
        updateData.specialRequirements = specialRequirements;
      }

      if (status === "cancelled") {
        updateData.status = "cancelled";
      }
    } else {
      if (Object.keys(req.body).length !== 1 || status === undefined) {
        return res.status(400).json({
          message: "Managers and admins can only update booking status",
        });
      }

      const allowedStatuses = isAdmin
        ? [
            "pending",
            "confirmed",
            "rejected",
            "cancelled",
            "completed",
            "preparation",
            "in_progress",
          ]
        : ["confirmed", "rejected", "completed", "preparation", "in_progress"];

      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({ message: "Invalid booking status" });
      }

      if (isManager) {
        const managerTransitions: Record<string, string[]> = {
          pending: ["confirmed", "rejected"],
          confirmed: ["preparation"],
          preparation: ["in_progress"],
          in_progress: ["completed"],
        };

        if (!managerTransitions[booking.status]?.includes(status)) {
          return res.status(400).json({
            message: "Invalid status transition",
          });
        }
      }

      updateData.status = status;
    }

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ message: "No changes provided" });
    }

    updateData.updatedAt = new Date().toISOString();

    await bookings.updateOne(
      { _id: new ObjectId(id) },
      { $set: updateData }
    );

    const updatedBooking = await bookings.findOne({
      _id: new ObjectId(id),
    });

    if (!updatedBooking) {
      return res.status(404).json({ message: "Booking not found" });
    }

    const { _id, ...item } = updatedBooking;

    res.json({
      data: { id: _id.toString(), ...item },
      message: "Booking updated successfully",
    });
  } catch (error) {
    next(error);
  }
});

export default router;
