import { ObjectId } from "mongodb";
import { Router } from "express";
import { db } from "../app/config/db.js";
import { verifyToken } from "../middleware/authmiddleware.js";

const router = Router();

const users = db.collection("user");
const bookings = db.collection("bookings");
const packages = db.collection("packages");
const payments = db.collection("payments");

router.get("/overview", verifyToken, async (req, res, next) => {
  try {
    const user = req.user!;
    const role = user.role;

    if (!["admin", "manager", "customer"].includes(role || "")) {
      return res.status(403).json({ message: "Access denied" });
    }

    let bookingFilter: Record<string, unknown> = {};
    let packageFilter: Record<string, unknown> = {};

    if (role === "customer") {
      bookingFilter = { customerId: user.id };
    }

    if (role === "manager") {
      packageFilter = { "manager.id": user.id };

      const managerPackages = await packages
        .find(packageFilter)
        .project({ _id: 1 })
        .toArray();

      const packageIds = managerPackages.map((item) =>
        item._id.toString()
      );

      bookingFilter = { packageId: { $in: packageIds } };
    }

    const bookingIds = await bookings
      .find(bookingFilter)
      .project({ _id: 1 })
      .toArray();

    const bookingIdStrings = bookingIds.map((item) =>
      item._id.toString()
    );

    const [
      totalBookings,
      pendingBookings,
      confirmedBookings,
      completedBookings,
      totalPackages,
      totalCustomers,
      totalManagers,
      unpaidCompletedBookings,
      paidPaymentSummary,
      recent,
    ] = await Promise.all([
      bookings.countDocuments(bookingFilter),
      bookings.countDocuments({ ...bookingFilter, status: "pending" }),
      bookings.countDocuments({ ...bookingFilter, status: "confirmed" }),
      bookings.countDocuments({ ...bookingFilter, status: "completed" }),

      packages.countDocuments(
        role === "manager" ? packageFilter : {}
      ),

      users.countDocuments({ role: "customer" }),
      users.countDocuments({ role: "manager" }),

      bookings.countDocuments({
        ...bookingFilter,
        status: "completed",
        paymentStatus: { $ne: "paid" },
      }),

      bookingIdStrings.length
        ? payments.aggregate([
            {
              $match: {
                status: "paid",
                bookingId: { $in: bookingIdStrings },
              },
            },
            {
              $group: {
                _id: null,
                totalAmount: { $sum: "$amount" },
                transactions: { $sum: 1 },
              },
            },
          ]).toArray()
        : Promise.resolve([]),

      bookings
        .find(bookingFilter)
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
    ]);

    const revenue = paidPaymentSummary[0]?.totalAmount ?? 0;
    const transactions = paidPaymentSummary[0]?.transactions ?? 0;

    const recentPackageIds = [
      ...new Set(
        recent
          .map((booking) => booking.packageId)
          .filter((id): id is string => typeof id === "string")
      ),
    ];

    const packageObjectIds = recentPackageIds
  .filter((id) => ObjectId.isValid(id))
  .map((id) => new ObjectId(id));

const packageDocuments = packageObjectIds.length
  ? await packages
      .find({ _id: { $in: packageObjectIds } })
      .project({ name: 1 })
      .toArray()
  : [];

    const packageNames = new Map(
      packageDocuments.map((item) => [
        item._id.toString(),
        item.name,
      ])
    );

    const recentBookings = recent.map((booking) => ({
      id: booking._id.toString(),
      packageName:
        packageNames.get(booking.packageId) || "Catering Package",
      eventDate: booking.eventDate ?? null,
      guestCount: booking.guestCount ?? 0,
      status: booking.status ?? "pending",
      paymentStatus: booking.paymentStatus ?? "unpaid",
      totalPrice: booking.totalPrice ?? 0,
      createdAt: booking.createdAt ?? null,
    }));

    let stats: Record<string, number> = {};

    if (role === "customer") {
      stats = {
        totalBookings,
        pendingBookings,
        confirmedBookings,
        completedEvents: completedBookings,
        totalAmountPaid: revenue,
      };
    }

    if (role === "manager") {
      stats = {
        totalPackages,
        totalBookingRequests: totalBookings,
        confirmedBookings,
        completedEvents: completedBookings,
        totalRevenue: revenue,
        completedEventsAwaitingPayment: unpaidCompletedBookings,
      };
    }

    if (role === "admin") {
      stats = {
        totalCustomers,
        totalManagers,
        totalPackages,
        totalBookings,
        totalCompletedEvents: completedBookings,
        totalRevenueReceived: revenue,
      };
    }

    res.json({
      success: true,
      data: {
        role,
        stats,
        recentBookings,
        totalPaidTransactions: transactions,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
