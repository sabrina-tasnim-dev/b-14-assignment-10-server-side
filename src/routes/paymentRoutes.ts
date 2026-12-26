
import express, { Router } from "express";
import { ObjectId, type Filter } from "mongodb";
import { db } from "../app/config/db.js";
import {
  verifyToken,
  verifyRole,
} from "../middleware/authmiddleware.js";
import {
  createCheckoutSession,
  validateTransaction,
  SSLCommerzSessionError,
  type TransactionValidation,
} from "../services/sslcommerzService.js";

const router = Router();

// One superseded payment attempt. Every rotation appends here so the
// complete attempt history of a booking is kept.
type PaymentAttempt = {
  tranId: string;
  status: string;
  amount: number | null;
  gatewayUrl: string | null;
  failureReason: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  rotatedAt: string;
  paidAt?: string;
  valId?: string;
};

type PaymentRecord = {
  _id?: ObjectId;
  tranId: string;
  bookingId: string;
  customerId: string;
  amount: number;
  currency: string;
  status: string;
  method?: string;
  gatewayUrl?: string | null;
  sessionExpiresAt?: number | null;
  failureReason?: string | null;
  attempts?: PaymentAttempt[];
  createdAt: string;
  updatedAt: string;
  valId?: string;
  paidAt?: string;
  settledTranId?: string;
};

const bookings = db.collection("bookings");
const packages = db.collection("packages");
const payments = db.collection<PaymentRecord>("payments");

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

// A pending session whose gateway URL is younger than this is served back
// to the customer as-is: no second gateway call, no second session.
const SESSION_REUSE_MS = 30 * 60 * 1000;

// One booking owns one payment document (unique bookingId index). The
// first attempt uses a deterministic id; later attempts only get a new id
// after the previous one is confirmed failed/cancelled/expired.
const baseTranId = (bookingId: string) => `cp${bookingId}`;
const nextTranId = (bookingId: string) =>
  `cp${bookingId}-${Date.now().toString(36)}`;

type PaymentDoc = PaymentRecord & { _id: ObjectId };

const TERMINAL_STATUSES = ["failed", "cancelled", "expired"];

// Snapshot of the attempt being superseded, kept inside `attempts` so the
// complete history of a booking's payment attempts survives rotation.
function attemptSnapshot(payment: PaymentDoc): PaymentAttempt {
  return {
    tranId: payment.tranId,
    status: payment.status,
    amount: typeof payment.amount === "number" ? payment.amount : null,
    gatewayUrl:
      typeof payment.gatewayUrl === "string" ? payment.gatewayUrl : null,
    failureReason:
      typeof payment.failureReason === "string" ? payment.failureReason : null,
    createdAt:
      typeof payment.createdAt === "string" ? payment.createdAt : null,
    updatedAt:
      typeof payment.updatedAt === "string" ? payment.updatedAt : null,
    rotatedAt: new Date().toISOString(),
  };
}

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
// Looks up superseded attempts too, so a late callback for an older
// tran_id can never be lost after an attempt rotation.
async function settlePayment(
  tranId: string,
  valId: string | null
): Promise<{ outcome: SettleOutcome; bookingId?: string }> {
  const payment = (await payments.findOne({
    $or: [{ tranId }, { "attempts.tranId": tranId }],
  })) as PaymentDoc | null;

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
      const now = new Date().toISOString();
      const failedStatus =
        validationStatus === "CANCELLED" || validationStatus === "EXPIRED"
          ? validationStatus.toLowerCase()
          : "failed";

      if (payment.tranId === tranId) {
        // Only the active attempt may change the document status; a late
        // rejection for a superseded attempt must not clobber it.
        await payments.updateOne(
          { tranId, status: "pending" },
          { $set: { status: failedStatus, updatedAt: now } }
        );
      } else {
        await payments.updateOne(
          { _id: payment._id, "attempts.tranId": tranId },
          {
            $set: {
              "attempts.$.status": failedStatus,
              "attempts.$.updatedAt": now,
            },
          }
        );
      }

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

  // Single atomic guard: a concurrent success/IPN for the same booking
  // loses this update and is reported as already paid instead of
  // settling twice.
  const settled = await payments.updateOne(
    { _id: payment._id, status: { $ne: "paid" } },
    {
      $set: {
        status: "paid",
        valId,
        method,
        paidAt: now,
        updatedAt: now,
        settledTranId: tranId,
      },
    }
  );

  if (settled.modifiedCount !== 1) {
    return { outcome: "already-paid", bookingId };
  }

  if (payment.tranId !== tranId) {
    await payments.updateOne(
      { _id: payment._id, "attempts.tranId": tranId },
      {
        $set: {
          "attempts.$.status": "paid",
          "attempts.$.paidAt": now,
          "attempts.$.valId": valId,
        },
      }
    );
  }

  await bookings.updateOne(
    { _id: new ObjectId(bookingId), paymentStatus: { $ne: "paid" } },
    { $set: { paymentStatus: "paid", updatedAt: now } }
  );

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

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      // One payment document per booking (unique bookingId index), so a
      // retry can never create a second active payment session.
      let payment = await payments.findOne({ bookingId });

      if (payment && payment.status === "paid") {
        // Repair a booking whose paid flag was not written after the
        // payment was already verified.
        if (booking.paymentStatus !== "paid") {
          await bookings.updateOne(
            { _id: booking._id, paymentStatus: { $ne: "paid" } },
            { $set: { paymentStatus: "paid", updatedAt: nowIso } }
          );
        }

        return res
          .status(409)
          .json({ message: "This booking is already paid" });
      }

      if (!payment) {
        try {
          await payments.insertOne({
            tranId: baseTranId(bookingId),
            bookingId,
            customerId: req.user!.id,
            amount,
            currency: "BDT",
            status: "pending",
            method: "SSLCommerz",
            gatewayUrl: null,
            sessionExpiresAt: null,
            attempts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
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

        payment = await payments.findOne({ bookingId });
      } else if (payment.status === "pending") {
        const storedUrl =
          typeof payment.gatewayUrl === "string" ? payment.gatewayUrl : "";
        const expiresAt =
          typeof payment.sessionExpiresAt === "number"
            ? payment.sessionExpiresAt
            : 0;

        // Closing the browser does not cancel anything: an untouched
        // pending attempt keeps its session and is served back to the
        // customer without calling the gateway again.
        if (storedUrl && expiresAt > nowMs) {
          const fresh = await payments.findOne(
            { _id: payment._id },
            { projection: { status: 1 } }
          );

          if (fresh?.status === "paid") {
            return res
              .status(409)
              .json({ message: "This booking is already paid" });
          }

          return res.status(200).json({
            data: {
              transactionId: payment.tranId,
              gatewayUrl: storedUrl,
            },
            message: "Existing payment session reused",
          });
        }

        // Pending but without a reusable session (the previous gateway
        // call failed): keep the same tran_id — the gateway answers
        // idempotently for it, so no second session can appear.
      } else if (TERMINAL_STATUSES.includes(String(payment.status))) {
        // Previous attempt is confirmed failed/cancelled/expired: only now
        // is a new unique tran_id generated, and the old attempt is kept
        // in history.
        const rotated = await payments.updateOne(
          { _id: payment._id, status: { $in: TERMINAL_STATUSES } },
          {
            $set: {
              tranId: nextTranId(bookingId),
              status: "pending",
              gatewayUrl: null,
              sessionExpiresAt: null,
              amount,
              currency: "BDT",
              customerId: req.user!.id,
              failureReason: null,
              updatedAt: nowIso,
            },
            $push: { attempts: attemptSnapshot(payment) },
          }
        );

        if (rotated.matchedCount === 0) {
          const fresh = await payments.findOne({ bookingId });

          if (fresh?.status === "paid") {
            return res
              .status(409)
              .json({ message: "This booking is already paid" });
          }

          return res.status(409).json({
            message: "A payment for this booking is already in progress",
          });
        }

        payment = await payments.findOne({ bookingId });
      } else {
        // Unknown state: do not touch the gateway.
        return res.status(409).json({
          message: "A payment for this booking is already in progress",
        });
      }

      if (!payment) {
        return res.status(409).json({
          message: "A payment for this booking is already in progress",
        });
      }

      if (!backendUrl) {
        return res
          .status(500)
          .json({ message: "Server callback URL is not configured" });
      }

      const tranId = payment.tranId;

      let gatewayUrl: string;

      try {
        gatewayUrl = await createCheckoutSession({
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
      } catch (error) {
        const kind =
          error instanceof SSLCommerzSessionError ? error.kind : "unknown";
        const reason = error instanceof Error ? error.message : String(error);

        if (kind === "rejected") {
          // The gateway answered and refused: no session exists for this
          // tran_id, so the attempt is confirmed failed and the next
          // retry is allowed to generate a new tran_id.
          console.error("SSLCommerz checkout initialization rejected:", reason);

          await payments.updateOne(
            { _id: payment._id, tranId, status: "pending" },
            {
              $set: {
                status: "failed",
                failureReason: reason,
                updatedAt: new Date().toISOString(),
              },
            }
          );

          return res.status(502).json({
            message:
              "The payment gateway rejected this payment session. Please try again.",
          });
        }

        // Gateway status unknown (timeout / HTTP 5xx / non-JSON). The
        // pending attempt and its tran_id are kept untouched so a retry
        // can never open a second session for this booking.
        console.error(
          "SSLCommerz checkout initialization failed, gateway status unknown:",
          reason
        );

        return res.status(502).json({
          message:
            "The payment gateway status is unknown, so no new session was created. Please retry in a moment.",
        });
      }

      const stored = await payments.updateOne(
        { _id: payment._id, tranId, status: { $ne: "paid" } },
        {
          $set: {
            gatewayUrl,
            sessionExpiresAt: Date.now() + SESSION_REUSE_MS,
            amount,
            currency: "BDT",
            customerId: req.user!.id,
            updatedAt: new Date().toISOString(),
          },
        }
      );

      if (stored.matchedCount === 0) {
        // The payment settled while the session was being created.
        return res
          .status(409)
          .json({ message: "This booking is already paid" });
      }

      res.status(201).json({
        data: { transactionId: tranId, gatewayUrl },
        message: "Checkout session created",
      });
    } catch (error) {
      next(error);
    }
  }
);

// SSLCommerz delivers the browser callbacks either as a GET redirect or
// as an auto-submitted POST form, so both methods are accepted and the
// payload is read from query or body.
const callbackParser = express.urlencoded({ extended: true });

const callbackValue = (
  req: express.Request,
  key: string
): string | undefined =>
  getId(req.query[key]) ??
  getId((req.body as Record<string, unknown> | undefined)?.[key]);

// SSLCommerz success callback (browser redirect). The payment is only
// recorded after server-side validation — the redirect itself proves
// nothing.
const successCallback = async (
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) => {
  try {
    const valId = callbackValue(req, "val_id");
    const tranId = callbackValue(req, "tran_id");

    if (!tranId || !valId) {
      return redirectForResult(res, "invalid");
    }

    const { outcome, bookingId } = await settlePayment(tranId, valId);

    return redirectForResult(res, REDIRECT_RESULT[outcome], bookingId);
  } catch (error) {
    next(error);
  }
};

router.get("/success", callbackParser, successCallback);
router.post("/success", callbackParser, successCallback);

// SSLCommerz fail/cancel callback. Never marks a payment as paid; a later
// verified success or IPN can still settle it. If the gateway attached a
// val_id it is verified first, so a fail/cancel redirect can never bury a
// payment that actually went through.
function terminalCallback(status: "failed" | "cancelled", result: string) {
  return async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    try {
      const tranId = callbackValue(req, "tran_id");
      const valId = callbackValue(req, "val_id");
      let bookingId: string | undefined;

      if (tranId && valId) {
        const verified = await settlePayment(tranId, valId);

        if (
          verified.outcome === "paid" ||
          verified.outcome === "already-paid"
        ) {
          return redirectForResult(res, "paid", verified.bookingId);
        }

        bookingId = verified.bookingId;
      }

      if (tranId) {
        const payment = await payments.findOne(
          { tranId },
          { projection: { bookingId: 1 } }
        );
        bookingId =
          bookingId ??
          (payment && typeof payment.bookingId === "string"
            ? payment.bookingId
            : undefined);

        await payments.updateOne(
          { tranId, status: "pending" },
          { $set: { status, updatedAt: new Date().toISOString() } }
        );
      }

      return redirectForResult(res, result, bookingId);
    } catch (error) {
      next(error);
    }
  };
}

const failCallback = terminalCallback("failed", "failed");
const cancelCallback = terminalCallback("cancelled", "cancelled");

router.get("/fail", callbackParser, failCallback);
router.post("/fail", callbackParser, failCallback);
router.get("/cancel", callbackParser, cancelCallback);
router.post("/cancel", callbackParser, cancelCallback);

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
