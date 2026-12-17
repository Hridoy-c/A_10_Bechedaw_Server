import { db } from '../../config/db.ts';

/**
 * Reads users from the "user" collection created by Better Auth.
 * Only safe profile fields are returned — no passwords, tokens or secrets.
 */
export async function getAllUsers() {
  const users = await db
    .collection('user')
    .find(
      {},
      {
        projection: {
          name: 1,
          email: 1,
          image: 1,
          emailVerified: 1,
          role: 1,
          sellerStatus: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      },
    )
    .sort({ createdAt: -1 })
    .toArray();

  return users.map((user) => ({
    id: String(user._id),
    name: user.name ?? '',
    email: user.email ?? '',
    image: user.image ?? null,
    emailVerified: user.emailVerified ?? false,
    role: user.role ?? 'user',
    sellerStatus: user.sellerStatus ?? 'none',
    createdAt: user.createdAt ?? null,
    updatedAt: user.updatedAt ?? null,
  }));
}
