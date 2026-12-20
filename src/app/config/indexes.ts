
import type { Db } from "mongodb";

export async function createIndexes(db: Db) {
  // Review: one review per booking
  await db.collection("reviews").createIndex(
    { bookingId: 1 },
    {
      unique: true,
      partialFilterExpression: {
        bookingId: { $type: "string" },
      },
    }
  );

  // Booking: faster customer and package queries
  await db.collection("bookings").createIndex({ customerId: 1 });
  await db.collection("bookings").createIndex({ packageId: 1 });

  // Package: faster manager queries
  await db.collection("packages").createIndex({ "manager.id": 1 });

  console.log("Database indexes created successfully");
}
