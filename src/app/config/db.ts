import { MongoClient } from 'mongodb';

const client = new MongoClient(process.env.MONGODB_URL as string);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    
    const db=client.db("caterpro")
    return db;
  } catch (err) {
    console.error("MongoDB connection failed:",err);
     process.exit(1);
  }
}

// Call this only when your application terminates
export async function disconnectFromMongoDB() {
  await client.close();
}