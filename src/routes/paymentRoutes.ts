
import express, { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../app/config/db.js";
import {
  verifyToken,
  verifyRole,
} from "../middleware/authmiddleware.js";
import {
  createCheckoutSession,
  validateTransaction,
  type TransactionValidation,
} from "../services/sslcommerzService.js";

const router = Router();

const bookings = db.collection("bookings");
const packages = db.collection("packages");
const payments = db.collection("payments");

const verifyCustomer = verifyRole("customer");

const getId = (value: unknown): string | undefined => {
  if (typeof value === "string" && value) return value;
  if (Array.isArray(value) && typeof value[0] === "string" && value[0]) {
    return value[0];
  }
  return undefined;
};

const backendUrl = (process.env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "");
const frontendUrl = (process.env.FRONTEND_URL ?? "").replace(/\/+$/, "");

// SSLCommerz accepts transactions between 10.00 and 500000.00 BDT.
const MIN_AMOUNT = 10;
const MAX_AMOUNT = 500000;

const VALIDATION_SUCCEEDED = new Set(["VALID", "VALIDATED"]);
const VALIDATION_REJECTED = new Set([
  "FAILED",
  "INVALID_TRANSACTION",
  "UNATTEMPTED",
  "EXPIRED",
  "CANCELLED",
]);

type SettleOutcome =
  | "paid"
  | "already-paid"
  | "failed"
  | "mismatch"
  | "unverified"
  | "invalid";

const REDIRECT_RESULT: Record<SettleOutcome, string> = {
  paid: "paid",
  "already-paid": "paid",
  failed: "failed",
  mismatch: "invalid",
  unverified: "pending",
  invalid: "invalid",
};

function redirectForResult(
  res: express.Response,
  result: string,
  bookingId?: string
) {
  if (!frontendUrl) {
    return res.status(500).json({ message: "FRONTEND_URL is missing" });
  }

  const params = new URLSearchParams({ result });
  if (bookingId) params.set("bookingId", bookingId);

  return res.redirect(
    `${frontendUrl}/dashboard/customer/payments?${params.toString()}`
  );
}

// Confirms a transaction through the SSLCommerz validation API and settles
// the payment record atomically. Safe to call repeatedly from the success
// callback and the IPN: only the first settlement moves the booking to paid.
async function settlePayment(
  tranId: string,
  valId: string | null
): Promise<{ outcome: SettleOutcome; bookingId?: string }> {
  const payment = await payments.findOne({ tranId });

  if (!payment || typeof payment.bookingId !== "string") {
    return { outcome: "invalid" };
  }

  const bookingId = payment.bookingId;

  if (payment.status === "paid") {
    return { outcome: "already-paid", bookingId };
  }

  if (!valId) {
    return { outcome: "invalid", bookingId };
  }

  let validation: TransactionValidation;

  try {
    validation = await validateTransaction(valId);
  } catch (error) {
    console.error("SSLCommerz validation request failed:", error);
    return { outcome: "unverified", bookingId };
  }

  const validationStatus =
    typeof validation.status === "string" ? validation.status : "";

  if (!VALIDATION_SUCCEEDED.has(validationStatus)) {
    if (VALIDATION_REJECTED.has(validationStatus)) {
      await payments.updateOne(
        { tranId, status: "pending" },
        {
          $set: {
            status: "failed",
            updatedAt: new Date().toISOString(),
          },
        }
      );
      return { outcome: "failed", bookingId };
    }

    return { outcome: "unverified", bookingId };
  }

  const booking = await bookings.findOne({
    _id: new ObjectId(bookingId),
  });

  if (!booking || typeof booking.totalPrice !== "number") {
    return { outcome: "mismatch", bookingId };
  }

  const validatedAmount = Number(validation.amount);
  const validatedTranId =
    typeof validation.tran_id === "string" ? validation.tran_id : null;
  const validatedCurrency =
    typeof validation.currency === "string" ? validation.currency : null;

  const amountMatches =
    Number.isFinite(validatedAmount) &&
    Math.abs(validatedAmount - booking.totalPrice) < 0.01;
  const tranMatches = validatedTranId === null || validatedTranId === tranId;
  const currencyMatches =
    validatedCurrency === null || validatedCurrency === "BDT";

  if (!amountMatches || !tranMatches || !currencyMatches) {
    console.error("SSLCommerz validation mismatch:", {
      tranId,
      validatedAmount,
      expectedAmount: booking.totalPrice,
      validatedTranId,
      validatedCurrency,
    });
    return { outcome: "mismatch", bookingId };
  }

  const now = new Date().toISOString();
  const method =
    (typeof validation.card_type === "string" && validation.card_type) ||
    (typeof validation.card_brand === "string" && validation.card_brand) ||
    (typeof payment.method === "string" ? payment.method : "SSLCommerz");

  const settled = await payments.updateOne(
    { tranId, status: { $ne: "paid" } },
    {
      $set: {
        status: "paid",
        valId,
        method,
        paidAt: now,
        updatedAt: now,
      },
    }
  );

  if (settled.modifiedCount === 1) {
    await bookings.updateOne(
      { _id: new ObjectId(bookingId), paymentStatus: { $ne: "paid" } },
      { $set: { paymentStatus: "paid", updatedAt: now } }
    );
  }

  return { outcome: "paid", bookingId };
}

// GET: Payment list (role-based)
router.get("/", verifyToken, async (req, res, next) => {
  try {
    let filter: Record<string, unknown> = {};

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

      const managerBookings = await bookings
        .find({ packageId: { $in: packageIds } })
        .project({ _id: 1 })
        .toArray();

      filter = {
        bookingId: { $in: managerBookings.map((item) => item._id.toString()) },
      };
    } else if (req.user!.role !== "admin") {
      return res.status(403).json({ message: "Access denied" });
    }

    const result = await payments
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

// POST: Start SSLCommerz checkout (Customer only, own completed bookings).
// The amount always comes from the booking stored in MongoDB — never from
// the request body.
router.post(
  "/checkout/:bookingId",
  verifyToken,
  verifyCustomer,
  async (req, res, next) => {
    try {
      const bookingId = getId(req.params.bookingId);

      if (!bookingId || !ObjectId.isValid(bookingId)) {
        return res.status(400).json({ message: "Invalid booking ID" });
      }

      const booking = await bookings.findOne({
        _id: new ObjectId(bookingId),
      });

      if (!booking) {
        return res.status(404).json({ message: "Booking not found" });
      }

      if (booking.customerId !== req.user!.id) {
        return res.status(403).json({ message: "Access denied" });
      }

      if (booking.status !== "completed") {
        return res
          .status(400)
          .json({ message: "Only completed bookings can be paid" });
      }

      if (booking.paymentStatus === "paid") {
        return res
          .status(409)
          .json({ message: "This booking is already paid" });
      }

      const amount = booking.totalPrice;

      if (typeof amount !== "number" || !Number.isFinite(amount)) {
        return res
          .status(400)
          .json({ message: "This booking has no payable amount" });
      }

      if (amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
        return res.status(400).json({
          message: `Payment amount must be between ${MIN_AMOUNT} and ${MAX_AMOUNT} BDT`,
        });
      }

      const tranId = `cp${bookingId}`;
      const existingPayment = await payments.findOne({ tranId });

      if (existingPayment) {
        if (existingPayment.status === "paid") {
          // Repair a booking whose paid flag was not written after the
          // payment was already verified.
          if (booking.paymentStatus !== "paid") {
            await bookings.updateOne(
              { _id: booking._id, paymentStatus: { $ne: "paid" } },
              {
                $set: {
                  paymentStatus: "paid",
                  updatedAt: new Date().toISOString(),
                },
              }
            );
          }

          return res
            .status(409)
            .json({ message: "This booking is already paid" });
        }

        // Reuse the single payment record for this booking so a retry can
        // never create a duplicate transaction.
        const reused = await payments.updateOne(
          { tranId, status: { $ne: "paid" } },
          {
            $set: {
              status: "pending",
              amount,
              currency: "BDT",
              customerId: req.user!.id,
              updatedAt: new Date().toISOString(),
            },
          }
        );

        if (reused.matchedCount === 0) {
          // The payment settled between the lookup above and this update.
          return res
            .status(409)
            .json({ message: "This booking is already paid" });
        }
      } else {
        const now = new Date().toISOString();

        try {
          await payments.insertOne({
            tranId,
            bookingId,
            customerId: req.user!.id,
            amount,
            currency: "BDT",
            status: "pending",
            method: "SSLCommerz",
            createdAt: now,
            updatedAt: now,
          });
        } catch (error) {
          // Unique index on bookingId/tranId: a concurrent checkout for the
          // same booking must not create a second payment record.
          if (
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === 11000
          ) {
            return res.status(409).json({
              message: "A payment for this booking is already in progress",
            });
          }
          throw error;
        }
      }

      if (!backendUrl) {
        return res
          .status(500)
          .json({ message: "Server callback URL is not configured" });
      }

      try {
        const gatewayUrl = await createCheckoutSession({
          tranId,
          totalAmount: amount,
          customerName: req.user!.name || "Customer",
          customerEmail: req.user!.email || "",
          customerAddress: booking.location || "N/A",
          productName: `Catering booking #${bookingId.slice(-6)}`,
          productCategory: "Catering Service",
          itemCount:
            typeof booking.guestCount === "number" ? booking.guestCount : 1,
          successUrl: `${backendUrl}/api/payments/success`,
          failUrl: `${backendUrl}/api/payments/fail`,
          cancelUrl: `${backendUrl}/api/payments/cancel`,
          ipnUrl: `${backendUrl}/api/payments/ipn`,
          valueA: bookingId,
        });

        res.status(201).json({
          data: { transactionId: tranId, gatewayUrl },
          message: "Checkout session created",
        });
      } catch (error) {
        console.error("SSLCommerz checkout initialization failed:", error);

        await payments.updateOne(
          { tranId, status: "pending" },
          {
            $set: {
              status: "failed",
              updatedAt: new Date().toISOString(),
            },
          }
        );

        res.status(502).json({
          message: "Could not initialize the payment session. Please try again.",
        });
      }
    } catch (error) {
      next(error);
    }
  }
);

// GET: SSLCommerz success callback (browser redirect). The payment is only
// recorded after server-side validation — the redirect itself proves nothing.
router.get("/success", async (req, res, next) => {
  try {
    const valId = getId(req.query.val_id);
    const tranId = getId(req.query.tran_id);

    if (!tranId || !valId) {
      return redirectForResult(res, "invalid");
    }

    const { outcome, bookingId } = await settlePayment(tranId, valId);

    return redirectForResult(res, REDIRECT_RESULT[outcome], bookingId);
  } catch (error) {
    next(error);
  }
});

// GET: SSLCommerz fail callback. Never marks a payment as paid; a later
// verified success or IPN can still settle it.
router.get("/fail", async (req, res, next) => {
  try {
    const tranId = getId(req.query.tran_id);
    let bookingId: string | undefined;

    if (tranId) {
      const payment = await payments.findOne(
        { tranId },
        { projection: { bookingId: 1 } }
      );
      bookingId =
        payment && typeof payment.bookingId === "string"
          ? payment.bookingId
          : undefined;

      await payments.updateOne(
        { tranId, status: "pending" },
        {
          $set: {
            status: "failed",
            updatedAt: new Date().toISOString(),
          },
        }
      );
    }

    return redirectForResult(res, "failed", bookingId);
  } catch (error) {
    next(error);
  }
});

// GET: SSLCommerz cancel callback. Never marks a payment as paid.
router.get("/cancel", async (req, res, next) => {
  try {
    const tranId = getId(req.query.tran_id);
    let bookingId: string | undefined;

    if (tranId) {
      const payment = await payments.findOne(
        { tranId },
        { projection: { bookingId: 1 } }
      );
      bookingId =
        payment && typeof payment.bookingId === "string"
          ? payment.bookingId
          : undefined;

      await payments.updateOne(
        { tranId, status: "pending" },
        {
          $set: {
            status: "cancelled",
            updatedAt: new Date().toISOString(),
          },
        }
      );
    }

    return redirectForResult(res, "cancelled", bookingId);
  } catch (error) {
    next(error);
  }
});

// POST: SSLCommerz IPN (server to server). The payload is re-verified
// through the validation API before anything is marked as paid.
router.post(
  "/ipn",
  express.urlencoded({ extended: true }),
  async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const query = req.query as Record<string, unknown>;

      const valId = getId(body.val_id) ?? getId(query.val_id) ?? null;
      const tranId = getId(body.tran_id) ?? getId(query.tran_id);

      if (!tranId) {
        return res.status(400).json({ message: "Invalid IPN payload" });
      }

      if (!valId) {
        // Without a validation id the transaction can never be confirmed.
        // Acknowledge the notification but leave the payment untouched —
        // the browser callbacks or a later IPN can still settle it.
        return res.json({ received: true, outcome: "unverified" });
      }

      const { outcome } = await settlePayment(tranId, valId);

      return res.json({ received: true, outcome });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
