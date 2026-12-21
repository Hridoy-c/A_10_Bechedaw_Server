import type { ClientSession } from "mongodb";
import { MongoClient } from "mongodb";
import "dotenv/config";

export const mongoClient = new MongoClient(process.env.MONGODB_URI as string);

/**
 * Seller applications are a separate collection from the existing user collection.
 * These indexes keep one application per account and make admin filtering fast.
 */
async function ensureIndexes() {
  try {
    const applications = mongoClient
      .db("Bechedaw")
      .collection("sellerApplications");
    const orders = mongoClient.db("Bechedaw").collection("order");
    const reviews = mongoClient.db("Bechedaw").collection("review");

    await Promise.all([
      mongoClient
        .db("Bechedaw")
        .collection("payments")
        .createIndex({ transactionId: 1 }, { unique: true }),
      mongoClient
        .db("Bechedaw")
        .collection("payments")
        .createIndex({ buyerId: 1, createdAt: -1 }),
      mongoClient
        .db("Bechedaw")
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
  const session = mongoClient.startSession();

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
  try {
    await mongoClient.connect();
    await ensureIndexes();

    console.log("You successfully connected to MongoDB!");
    return mongoClient;
  } catch (err) {
    console.dir(err);
  }
}

export const db = mongoClient.db("Bechedaw");

// Call this only when your application terminates
export async function disconnectFromMongoDB() {
  await mongoClient.close();
}
