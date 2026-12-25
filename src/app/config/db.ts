import { MongoClient, type Db } from 'mongodb';

const mongoUrl = process.env.MONGODB_URL;

if (!mongoUrl) {
  throw new Error("MONGODB_URL is missing from environment variables");
}

// Bound how long an operation may wait for a reachable primary. The 30s driver
// default stalled a request past a Vercel invocation budget whenever Atlas was
// briefly unreachable; 10s fails fast and the next request simply retries.
export const client = new MongoClient(mongoUrl, {
  serverSelectionTimeoutMS: 10_000,
});
export const db: Db = client.db("caterpro");

// A failed connect() leaves this client's topology permanently closed and the
// driver never reconnects on its own (autoConnect only runs when there is no
// topology at all). That is what turned one transient Atlas blip into a whole
// function instance that answered 500 to every DB-backed auth call
// (Better Auth: FAILED_TO_GET_SESSION) until Vercel recycled it.
// Reconnect only when there is no topology or the previous one was destroyed:
// connect() then rebuilds it, while a healthy or still-connecting topology is
// left untouched. Topology.isDestroyed() exists on the installed driver; if it
// were ever missing we simply keep today's behaviour instead of swapping a
// live topology out from under the driver.
export async function connectToMongoDB(): Promise<Db> {
  const topology = (client as unknown as {
    topology?: { isDestroyed?: () => boolean };
  }).topology;

  const needsConnect = !topology || topology.isDestroyed?.() === true;
  if (needsConnect) {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
  }

  return db;
}

// Call this only when your application terminates
export async function disconnectFromMongoDB() {
  await client.close();
}
