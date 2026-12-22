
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

  console.log("Database indexes created successfully");
}
