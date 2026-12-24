import type { ClientSession, Db } from "mongodb";
import { MongoClient } from "mongodb";
import "dotenv/config";

export const DB_NAME = "Bechedaw";

let mongoClient: MongoClient | null = null;

/**
 * MongoClient is created lazily so importing the app (for example during a
 * build or a unit test) never needs a database URL. Missing configuration
 * fails on first database use with a clear message that contains no secrets.
 */
export function getMongoClient(): MongoClient {
  if (mongoClient) return mongoClient;

  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new Error("MONGODB_URI is required to connect to MongoDB.");
  }

  mongoClient = new MongoClient(uri, {
    serverSelectionTimeoutMS: 5_000,
  });
  return mongoClient;
}

/**
 * Existing modules call `db.collection(...)` directly. The proxy keeps that
 * API while resolving the client lazily.
 */
export const db: Db = new Proxy({} as Db, {
  get(_target, property) {
    const database = getMongoClient().db(DB_NAME);
    const value = Reflect.get(database, property, database);
    return typeof value === "function" ? value.bind(database) : value;
  },
});

/**
 * Creates the indexes used for moderation, payment records, orders, reviews
 * and the single notifications collection. Existing collections are unchanged.
 */
async function ensureIndexes() {
  try {
    const client = getMongoClient();
    const database = client.db(DB_NAME);
    const applications = database.collection("sellerApplications");
    const orders = database.collection("order");
    const reviews = database.collection("review");
    const notifications = database.collection("notifications");

    await Promise.all([
      database
        .collection("payments")
        .createIndex({ transactionId: 1 }, { unique: true }),
      database
        .collection("payments")
        .createIndex({ buyerId: 1, createdAt: -1 }),
      database
        .collection("stripeWebhookEvents")
        .createIndex({ id: 1 }, { unique: true }),
      applications.createIndex({ userId: 1 }, { unique: true }),
      applications.createIndex({ status: 1, createdAt: -1 }),
      // One order per Stripe session. Partial, because new orders start with null.
      orders.createIndex(
        { stripeSessionId: 1 },
        {
          unique: true,
          partialFilterExpression: { stripeSessionId: { $type: "string" } },
        },
      ),
      orders.createIndex({ buyerId: 1, createdAt: -1 }),
      orders.createIndex({ sellerId: 1, createdAt: -1 }),
      // One review per order.
      reviews.createIndex({ orderId: 1 }, { unique: true }),
      reviews.createIndex({ listingId: 1, createdAt: -1 }),
      reviews.createIndex({ buyerId: 1, createdAt: -1 }),
      reviews.createIndex({ sellerId: 1, createdAt: -1 }),
      // Owner-scoped notification list/unread queries and webhook deduplication.
      notifications.createIndex({ userId: 1, createdAt: -1 }),
      notifications.createIndex({ userId: 1, readAt: 1 }),
      notifications.createIndex(
        { dedupeKey: 1 },
        {
          unique: true,
          partialFilterExpression: { dedupeKey: { $type: "string" } },
        },
      ),
    ]);
  } catch (error) {
    console.error("Could not ensure indexes:", error);
  }
}

function isTransactionUnsupported(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /transaction/i.test(message) &&
    /replica set|mongos|not supported|not allowed/i.test(message)
  );
}

/**
 * Runs related writes in a MongoDB transaction when the deployment supports
 * one. Standalone MongoDB falls back to the caller's compensated writes.
 */
export async function withConsistentWrites<T>(
  work: (session?: ClientSession) => Promise<T>,
): Promise<T> {
  const session = getMongoClient().startSession();

  try {
    session.startTransaction({
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });

    const result = await work(session);
    await session.commitTransaction();
    return result;
  } catch (error) {
    if (session.inTransaction()) await session.abortTransaction();

    if (isTransactionUnsupported(error)) return work(undefined);
    throw error;
  } finally {
    await session.endSession();
  }
}

export async function connectToMongoDB() {
  const client = getMongoClient();

  try {
    await client.connect();
    await ensureIndexes();

    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.error("Failed to connect to MongoDB:", err);
    throw err;
  }
}

/** Readiness probe: returns false instead of throwing when Mongo is unavailable. */
export async function pingDatabase(timeoutMs = 2_000): Promise<boolean> {
  try {
    const database = getMongoClient().db(DB_NAME);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("MongoDB ping timed out.")), timeoutMs);
    });

    try {
      await Promise.race([database.command({ ping: 1 }), timeout]);
      return true;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

// Call this only when your application terminates
export async function disconnectFromMongoDB() {
  if (!mongoClient) return;
  await mongoClient.close();
  mongoClient = null;
}
