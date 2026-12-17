import type { Request, Response } from 'express';
import { getAllUsers } from './user.service.ts';

/** GET /api/v1/user */
export async function getAllUsersHandler(_req: Request, res: Response) {
  try {
    const users = await getAllUsers();
    res.status(200).json({ count: users.length, users });
  } catch (error) {
    console.error('Failed to load users:', error);
    res.status(500).json({ error: 'Could not load users.' });
  }
}
