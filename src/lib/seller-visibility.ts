import type { ObjectId } from 'mongodb';
import { db } from '../config/db.ts';

/** Ids (ObjectId and string forms) of banned or suspended users. Their listings must not be public. */
export async function hiddenSellerIds(): Promise<Array<ObjectId | string>> {
  const docs = await db
    .collection('user')
    .find({ $or: [{ banned: true }, { sellerSuspended: true }] }, { projection: { _id: 1 } })
    .toArray();

  return docs.flatMap((d) => [d._id as ObjectId, String(d._id)]);
}