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


router.get("/analytics", verifyToken, async (req, res) => {
  try {
    const role = req.user!.role;
    const managerId = req.user!.id;

    if (role !== "admin" && role !== "manager") {
      return res.status(403).json({ message: "Access denied" });
    }

    // Restrict manager analytics to their own packages.
    const packageDocuments =
      role === "manager"
        ? await packages
            .find({ "manager.id": managerId })
            .project({ _id: 1 })
            .toArray()
        : [];

    const packageIds = packageDocuments.map((item) =>
      item._id.toString()
    );

    const bookingMatch =
      role === "manager"
        ? { packageId: { $in: packageIds } }
        : {};

    // Shared lookup: match paid payments to their bookings.
    // For managers, include only bookings from their packages.
    const paymentLookup = {
      $lookup: {
        from: "bookings",
        let: {
          paymentBookingId: "$bookingId",
        },
        pipeline: [
          {
            $match: {
              $expr: {
                $eq: [
                  "$_id",
                  {
                    $convert: {
                      input: "$$paymentBookingId",
                      to: "objectId",
                      onError: null,
                      onNull: null,
                    },
                  },
                ],
              },
            },
          },
          ...(role === "manager"
            ? [{ $match: bookingMatch }]
            : []),
        ],
        as: "booking",
      },
    };

    const paymentScopeStages = [
      { $match: { status: "paid" } },
      paymentLookup,
      { $unwind: "$booking" },
    ];

    // 1. Monthly Revenue
    const monthlyRevenue = await payments
      .aggregate([
        ...paymentScopeStages,
        {
          $addFields: {
            paidDate: {
              $convert: {
                input: { $ifNull: ["$paidAt", "$createdAt"] },
                to: "date",
                onError: null,
                onNull: null,
              },
            },
            numericAmount: {
              $convert: {
                input: "$amount",
                to: "double",
                onError: 0,
                onNull: 0,
              },
            },
          },
        },
        { $match: { paidDate: { $ne: null } } },
        {
          $group: {
            _id: {
              $dateToString: {
                format: "%Y-%m",
                date: "$paidDate",
              },
            },
            revenue: { $sum: "$numericAmount" },
            transactions: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            month: "$_id",
            revenue: 1,
            transactions: 1,
          },
        },
        { $sort: { month: 1 } },
      ])
      .toArray();

    // Total validated paid revenue and transactions.
    const paidSummary = await payments
      .aggregate([
        ...paymentScopeStages,
        {
          $group: {
            _id: null,
            totalRevenue: {
              $sum: {
                $convert: {
                  input: "$amount",
                  to: "double",
                  onError: 0,
                  onNull: 0,
                },
              },
            },
            totalPaidTransactions: { $sum: 1 },
          },
        },
      ])
      .toArray();

    const totalRevenue = paidSummary[0]?.totalRevenue ?? 0;
    const totalPaidTransactions =
      paidSummary[0]?.totalPaidTransactions ?? 0;

    // 2. Booking Status Distribution
    const bookingStatusDistribution = await bookings
      .aggregate([
        { $match: bookingMatch },
        {
          $group: {
            _id: { $ifNull: ["$status", "unknown"] },
            count: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            status: "$_id",
            count: 1,
          },
        },
        { $sort: { count: -1 } },
      ])
      .toArray();

    // 3. Most Popular Packages
    const popularPackages = await bookings
      .aggregate([
        { $match: bookingMatch },
        {
          $group: {
            _id: "$packageId",
            totalBookings: { $sum: 1 },
          },
        },
        {
          $addFields: {
            packageObjectId: {
              $convert: {
                input: "$_id",
                to: "objectId",
                onError: null,
                onNull: null,
              },
            },
          },
        },
        {
          $lookup: {
            from: "packages",
            localField: "packageObjectId",
            foreignField: "_id",
            as: "package",
          },
        },
        { $unwind: "$package" },
        {
          $project: {
            _id: 0,
            packageId: "$_id",
            packageName: {
              $ifNull: ["$package.name", "Unnamed Package"],
            },
            totalBookings: 1,
          },
        },
        { $sort: { totalBookings: -1 } },
        { $limit: 10 },
      ])
      .toArray();

    // 4. Manager-wise Total Bookings
    const managerWiseTotalBookings = await bookings
      .aggregate([
        { $match: bookingMatch },
        {
          $addFields: {
            packageObjectId: {
              $convert: {
                input: "$packageId",
                to: "objectId",
                onError: null,
                onNull: null,
              },
            },
          },
        },
        {
          $lookup: {
            from: "packages",
            localField: "packageObjectId",
            foreignField: "_id",
            as: "package",
          },
        },
        { $unwind: "$package" },
        {
          $group: {
            _id: "$package.manager.id",
            managerName: {
              $first: {
                $ifNull: [
                  "$package.manager.name",
                  "Unknown Manager",
                ],
              },
            },
            totalBookings: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            managerId: "$_id",
            managerName: 1,
            totalBookings: 1,
          },
        },
        { $sort: { totalBookings: -1 } },
      ])
      .toArray();

    // 5. Completed Bookings Awaiting Payment
    const awaitingPaymentResult = await bookings
      .aggregate([
        {
          $match: {
            ...bookingMatch,
            status: "completed",
            paymentStatus: { $ne: "paid" },
          },
        },
        { $count: "count" },
      ])
      .toArray();

    const completedBookingsAwaitingPayment =
      awaitingPaymentResult[0]?.count ?? 0;

    // 6. Admin Platform-wide Statistics
    let platformStats = null;

    if (role === "admin") {
      const [
        customerCount,
        managerCount,
        packageCount,
        bookingCount,
        completedCount,
      ] = await Promise.all([
        users.aggregate([
          { $match: { role: "customer" } },
          { $count: "count" },
        ]).toArray(),

        users.aggregate([
          { $match: { role: "manager" } },
          { $count: "count" },
        ]).toArray(),

        packages.aggregate([
          { $count: "count" },
        ]).toArray(),

        bookings.aggregate([
          { $count: "count" },
        ]).toArray(),

        bookings.aggregate([
          { $match: { status: "completed" } },
          { $count: "count" },
        ]).toArray(),
      ]);

      platformStats = {
        totalCustomers: customerCount[0]?.count ?? 0,
        totalManagers: managerCount[0]?.count ?? 0,
        totalPackages: packageCount[0]?.count ?? 0,
        totalBookings: bookingCount[0]?.count ?? 0,
        totalCompletedBookings: completedCount[0]?.count ?? 0,
        totalPaidTransactions,
        totalRevenue,
      };
    }

    return res.status(200).json({
      data: {
        platformStats,
        managerWiseTotalBookings,
        monthlyRevenue,
        bookingStatusDistribution,
        popularPackages,
        completedBookingsAwaitingPayment,
        totalRevenue,
      },
    });
  } catch (error) {
    console.error("Dashboard analytics error:", error);
    return res.status(500).json({
      message: "Failed to load dashboard analytics",
    });
  }
});


export default router;
