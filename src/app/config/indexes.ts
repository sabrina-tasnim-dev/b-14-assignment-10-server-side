
import type { Db } from "mongodb";

export async function createIndexes(db: Db) {
  // Review: one review per booking
  await db.collection("reviews").createIndex(
    { bookingId: 1 },
    {
      unique: true,
    }
  );

await db.collection("jwks").createIndex(
  { id: 1 },
  { unique: true }
);

  // Booking: faster customer and package queries
  await db.collection("bookings").createIndex({ customerId: 1 });
  await db.collection("bookings").createIndex({ packageId: 1 });

  // Package: faster manager queries
  await db.collection("packages").createIndex({ "manager.id": 1 });

  // Payment: exactly one payment record per booking, unique gateway
  // transaction id
  await db.collection("payments").createIndex({ tranId: 1 }, { unique: true });
  await db.collection("payments").createIndex({ bookingId: 1 }, { unique: true });
  // Late success/IPN callbacks may reference a superseded attempt.
  await db.collection("payments").createIndex({ "attempts.tranId": 1 });
  await db
    .collection("payments")
    .createIndex({ customerId: 1, createdAt: -1 });

  // Manager application: at most one pending application per applicant
  await db.collection("managerApplications").createIndex(
    { applicantId: 1, status: 1 },
    {
      unique: true,
      partialFilterExpression: { status: "pending" },
    }
  );

  // Manager application: faster admin status listings
  await db
    .collection("managerApplications")
    .createIndex({ status: 1, createdAt: -1 });

  // User: faster admin customer/manager listings
  await db.collection("user").createIndex({ role: 1, createdAt: -1 });

  console.log("Database indexes created successfully");
}
