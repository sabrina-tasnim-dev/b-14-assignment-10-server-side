import { MongoClient } from 'mongodb';

const mongoUrl = process.env.MONGODB_URL;

if (!mongoUrl) {
  throw new Error("MONGODB_URL is missing from environment variables");
}

export const client = new MongoClient(mongoUrl as string);
export const db=client.db("caterpro")
export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return db;
  }
   catch (err) {
    console.error("MongoDB connection failed:",err);
     process.exit(1);
  }
}

// Call this only when your application terminates
export async function disconnectFromMongoDB() {
  await client.close();
}