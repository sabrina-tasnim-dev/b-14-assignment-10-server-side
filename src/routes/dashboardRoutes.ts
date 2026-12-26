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

    // Admin sees all packages; manager sees only their own packages.
    const packageFilter =
      role === "admin" ? {} : { "manager.id": managerId };

    const packageDocuments = await packages
      .find(packageFilter)
      .project({ name: 1, manager: 1 })
      .toArray();

    const packageMap = new Map(
      packageDocuments.map((item) => [
        item._id.toString(),
        {
          name: item.name || "Unnamed Package",
          managerId: item.manager?.id || "unknown",
          managerName: item.manager?.name || "Unknown Manager",
        },
      ]),
    );

    const packageIds = packageDocuments.map((item) =>
      item._id.toString(),
    );

    const bookingFilter =
      role === "admin"
        ? {}
        : { packageId: { $in: packageIds } };

    const bookingDocuments = await bookings
      .find(bookingFilter)
      .toArray();

    const bookingIds = bookingDocuments.map((item) =>
      item._id.toString(),
    );

    // Only validated paid transactions count as revenue.
    const paidPayments = bookingIds.length
      ? await payments
          .find({
            status: "paid",
            bookingId: { $in: bookingIds },
          })
          .toArray()
      : [];

    // 1. Monthly Revenue
    const monthlyRevenueMap = new Map<
      string,
      { revenue: number; transactions: number }
    >();

    for (const payment of paidPayments) {
      const paidDate = new Date(
        payment.paidAt || payment.createdAt,
      );

      if (Number.isNaN(paidDate.getTime())) continue;

      const month = paidDate.toISOString().slice(0, 7);
      const current = monthlyRevenueMap.get(month) || {
        revenue: 0,
        transactions: 0,
      };

      current.revenue += Number(payment.amount) || 0;
      current.transactions += 1;
      monthlyRevenueMap.set(month, current);
    }

    const monthlyRevenue = Array.from(
      monthlyRevenueMap,
      ([month, values]) => ({ month, ...values }),
    ).sort((a, b) => a.month.localeCompare(b.month));

    // 2. Booking Status Distribution
    const statusMap = new Map<string, number>();

    for (const booking of bookingDocuments) {
      const status = booking.status || "unknown";
      statusMap.set(status, (statusMap.get(status) || 0) + 1);
    }

    const bookingStatusDistribution = Array.from(
      statusMap,
      ([status, count]) => ({ status, count }),
    ).sort((a, b) => b.count - a.count);

    // 3. Most Popular Packages
    const popularPackageMap = new Map<
      string,
      { packageId: string; packageName: string; totalBookings: number }
    >();

    for (const booking of bookingDocuments) {
      const packageId = booking.packageId;
      const packageInfo = packageMap.get(packageId);

      if (!packageInfo) continue;

      const current = popularPackageMap.get(packageId) || {
        packageId,
        packageName: packageInfo.name,
        totalBookings: 0,
      };

      current.totalBookings += 1;
      popularPackageMap.set(packageId, current);
    }

    const popularPackages = Array.from(
      popularPackageMap.values(),
    ).sort((a, b) => b.totalBookings - a.totalBookings);

    // 4. Manager-wise Total Bookings
    const managerBookingMap = new Map<
      string,
      { managerId: string; managerName: string; totalBookings: number }
    >();

    for (const booking of bookingDocuments) {
      const packageInfo = packageMap.get(booking.packageId);
      if (!packageInfo) continue;

      const current = managerBookingMap.get(packageInfo.managerId) || {
        managerId: packageInfo.managerId,
        managerName: packageInfo.managerName,
        totalBookings: 0,
      };

      current.totalBookings += 1;
      managerBookingMap.set(packageInfo.managerId, current);
    }

    const managerWiseTotalBookings = Array.from(
      managerBookingMap.values(),
    ).sort((a, b) => b.totalBookings - a.totalBookings);

    // 5. Completed Bookings Awaiting Payment
    const completedBookingsAwaitingPayment = bookingDocuments.filter(
      (booking) =>
        booking.status === "completed" &&
        booking.paymentStatus !== "paid",
    ).length;

    const totalRevenue = paidPayments.reduce(
      (sum, payment) => sum + (Number(payment.amount) || 0),
      0,
    );

    // 6. Admin Platform-wide Statistics
    let platformStats = null;

    if (role === "admin") {
      const [
        totalCustomers,
        totalManagers,
        totalPackages,
        totalBookings,
        totalCompletedBookings,
      ] = await Promise.all([
        users.countDocuments({ role: "customer" }),
        users.countDocuments({ role: "manager" }),
        packages.countDocuments({}),
        bookings.countDocuments({}),
        bookings.countDocuments({ status: "completed" }),
      ]);

      platformStats = {
        totalCustomers,
        totalManagers,
        totalPackages,
        totalBookings,
        totalCompletedBookings,
        totalPaidTransactions: paidPayments.length,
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
