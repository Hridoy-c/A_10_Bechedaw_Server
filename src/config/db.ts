import { MongoClient } from 'mongodb';
import 'dotenv/config';

const client = new MongoClient(process.env.MONGODB_URI as string);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }

  
}


export const db = client.db('BeshedawDB');

// Call this only when your application terminates
export async function disconnectFromMongoDB() {
  await client.close();
}