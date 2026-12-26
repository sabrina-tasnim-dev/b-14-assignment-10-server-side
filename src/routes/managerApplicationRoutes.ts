
import { Router } from "express";
import { ObjectId } from "mongodb";
import { db } from "../app/config/db.js";
import {
  verifyToken,
  verifyCustomer,
  verifyAdmin,
} from "../middleware/authmiddleware.js";

const router = Router();

const managerApplications = db.collection("managerApplications");
const users = db.collection("user");

const STATUSES = ["pending", "approved", "rejected"];
const REVIEWABLE_STATUSES = ["approved", "rejected"];

const getId = (value: string | string[]) =>
  Array.isArray(value) ? value[0] : value;

const isDuplicateKeyError = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === 11000;

// applicantId is stored as a string, but older documents may hold an
// ObjectId. Accept both so approval always targets the recorded applicant.
const toApplicantObjectId = (value: unknown): ObjectId | null => {
  if (value instanceof ObjectId) return value;
  if (typeof value === "string" && ObjectId.isValid(value)) {
    return new ObjectId(value);
  }
  return null;
};

const applicantExists = async (value: unknown): Promise<boolean> => {
  const applicantObjectId = toApplicantObjectId(value);
  if (!applicantObjectId) return false;

  const applicant = await users.findOne(
    { _id: applicantObjectId },
    { projection: { _id: 1 } }
  );

  return applicant !== null;
};

// Put a failed approval back into "pending" so an admin can retry it.
const restorePendingReview = (applicationId: ObjectId, now: string) =>
  managerApplications.updateOne(
    { _id: applicationId },
    {
      $set: { status: "pending", updatedAt: now },
      $unset: { reviewNote: "", reviewedBy: "", reviewedAt: "" },
    }
  );

// Promote the recorded applicant to "manager". Admins are never modified and
// an applicant who is already a manager is left untouched, so re-running this
// is idempotent and can repair an approval whose role write never landed.
// Returns false when the applicant account cannot be found.
const promoteApplicant = async (value: unknown): Promise<boolean> => {
  const applicantId = toApplicantObjectId(value);
  if (!applicantId) return false;

  const applicant = await users.findOne({ _id: applicantId });
  if (!applicant) return false;

  if (applicant.role === "admin" || applicant.role === "manager") {
    return true;
  }

  const result = await users.updateOne(
    { _id: applicantId, role: { $ne: "admin" } },
    { $set: { role: "manager", updatedAt: new Date() } }
  );

  return result.matchedCount > 0;
};

// POST: Submit a manager application (Customer only)
router.post("/", verifyToken, verifyCustomer, async (req, res, next) => {
  try {
    const body = req.body ?? {};

    if (typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ message: "Invalid request body" });
    }

    const { message } = body as { message?: unknown };

    if (
      message !== undefined &&
      (typeof message !== "string" || message.trim().length > 2000)
    ) {
      return res.status(400).json({ message: "Invalid message" });
    }

    const applicantId = req.user!.id;

    if (!ObjectId.isValid(applicantId)) {
      return res.status(401).json({ message: "Invalid user account" });
    }

    const applicant = await users.findOne({ _id: new ObjectId(applicantId) });

    if (!applicant) {
      return res.status(401).json({ message: "User account not found" });
    }

    if (applicant.role === "admin" || applicant.role === "manager") {
      return res.status(400).json({
        message: "You already have manager access",
      });
    }

    const existing = await managerApplications.findOne({
      applicantId,
      status: "pending",
    });

    if (existing) {
      return res.status(409).json({
        message: "You already have a pending manager application",
      });
    }

    const now = new Date().toISOString();

    const application = {
      applicantId,
      applicantName:
        typeof applicant.name === "string" && applicant.name.trim()
          ? applicant.name
          : req.user!.name,
      applicantEmail:
        typeof applicant.email === "string" && applicant.email
          ? applicant.email
          : req.user!.email,
      ...(typeof message === "string" && message.trim()
        ? { message: message.trim() }
        : {}),
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };

    const result = await managerApplications.insertOne(application);

    res.status(201).json({
      data: { id: result.insertedId.toString(), ...application },
      message: "Manager application submitted successfully",
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return res.status(409).json({
        message: "You already have a pending manager application",
      });
    }

    next(error);
  }
});

// GET: All manager applications (Admin only, optional ?status= filter)
router.get("/", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const { status } = req.query;

    let filter = {};

    if (status !== undefined) {
      if (typeof status !== "string" || !STATUSES.includes(status)) {
        return res.status(400).json({ message: "Invalid status filter" });
      }

      filter = { status };
    }

    const result = await managerApplications
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    // Flag applications whose applicant account no longer exists so the
    // admin can see why approving them will fail.
    const data = await Promise.all(
      result.map(async ({ _id, ...application }) => ({
        id: _id.toString(),
        ...application,
        applicantExists: await applicantExists(application.applicantId),
      }))
    );

    res.json({ data });
  } catch (error) {
    next(error);
  }
});

// GET: Single manager application (Admin only)
router.get("/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const id = getId(req.params.id);

    if (!id || !ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid application ID" });
    }

    const application = await managerApplications.findOne({
      _id: new ObjectId(id),
    });

    if (!application) {
      return res.status(404).json({ message: "Manager application not found" });
    }

    const { _id, ...data } = application;

    res.json({
      data: {
        id: _id.toString(),
        ...data,
        applicantExists: await applicantExists(application.applicantId),
      },
    });
  } catch (error) {
    next(error);
  }
});

// PATCH: Approve or reject a manager application (Admin only)
router.patch("/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const id = getId(req.params.id);

    if (!id || !ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid application ID" });
    }

    const body = req.body ?? {};

    if (typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ message: "Invalid request body" });
    }

    const { status, reviewNote } = body as {
      status?: unknown;
      reviewNote?: unknown;
    };

    if (typeof status !== "string" || !REVIEWABLE_STATUSES.includes(status)) {
      return res.status(400).json({
        message: "Status must be 'approved' or 'rejected'",
      });
    }

    if (
      reviewNote !== undefined &&
      (typeof reviewNote !== "string" || reviewNote.trim().length > 500)
    ) {
      return res.status(400).json({ message: "Invalid review note" });
    }

    const applicationId = new ObjectId(id);
    const now = new Date().toISOString();

    const existing = await managerApplications.findOne({ _id: applicationId });

    if (!existing) {
      return res.status(404).json({ message: "Manager application not found" });
    }

    // Idempotent: repeating the same decision returns the stored result and
    // never changes any other user, so no duplicate promotion can happen.
    if (existing.status === status) {
      if (status === "approved") {
        // An approval can be recorded before the applicant's role write lands
        // (e.g. the rollback failed too). Re-running the idempotent promotion
        // repairs the role so a retried approval still promotes the applicant.
        let promoted = false;

        try {
          promoted = await promoteApplicant(existing.applicantId);
        } catch (promotionError) {
          await restorePendingReview(applicationId, now);

          return next(promotionError);
        }

        if (!promoted) {
          await restorePendingReview(applicationId, now);

          return res.status(404).json({
            message: "Applicant account not found; approval was not completed",
          });
        }
      }

      const { _id, ...data } = existing;

      return res.json({
        data: { id: _id.toString(), ...data },
        message:
          status === "approved"
            ? "Manager application approved"
            : "Manager application rejected",
      });
    }

    // Only a pending application can be reviewed; this filter also
    // prevents two admins from reviewing the same application.
    const reviewResult = await managerApplications.updateOne(
      { _id: applicationId, status: "pending" },
      {
        $set: {
          status,
          ...(typeof reviewNote === "string" && reviewNote.trim()
            ? { reviewNote: reviewNote.trim() }
            : {}),
          reviewedBy: req.user!.id,
          reviewedAt: now,
          updatedAt: now,
        },
      }
    );

    if (!reviewResult.matchedCount) {
      return res.status(409).json({
        message: "Manager application has already been reviewed",
      });
    }

    if (status === "approved") {
      let promoted = false;

      try {
        // Promote exactly the applicant recorded on this application.
        // Admins are never demoted; a missing applicant returns false.
        promoted = await promoteApplicant(existing.applicantId);
      } catch (promotionError) {
        await restorePendingReview(applicationId, now);

        return next(promotionError);
      }

      if (!promoted) {
        // The applicant is missing or was deleted: roll the approval back so
        // no user role changes and the application stays reviewable.
        await restorePendingReview(applicationId, now);

        return res.status(404).json({
          message: "Applicant account not found; approval was not completed",
        });
      }
    }

    // Rejection never touches the applicant's role.
    const reviewed = {
      ...existing,
      status,
      ...(typeof reviewNote === "string" && reviewNote.trim()
        ? { reviewNote: reviewNote.trim() }
        : {}),
      reviewedBy: req.user!.id,
      reviewedAt: now,
      updatedAt: now,
    };

    const { _id, ...data } = reviewed;

    res.json({
      data: { id: _id.toString(), ...data },
      message:
        status === "approved"
          ? "Manager application approved"
          : "Manager application rejected",
    });
  } catch (error) {
    next(error);
  }
});

export default router;
