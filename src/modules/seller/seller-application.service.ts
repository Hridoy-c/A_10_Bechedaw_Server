import type { Document, ObjectId, WithId } from 'mongodb';
import type { ClientSession } from 'mongodb';
import { ObjectId as ObjectIdValue } from 'mongodb';

import { db, withConsistentWrites } from '../../config/db.ts';
import { ServiceError, str, toObjectId } from '../../lib/admin-helpers.ts';
import {
  signedDocumentUrl,
  uploadVerificationDocument,
  type VerificationDocument,
} from '../../lib/verification-document.ts';

export type ApplicationStatus =
  | 'none'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'suspended'
  | 'banned';

const USER_FIELDS = {
  name: 1,
  email: 1,
  image: 1,
  phone: 1,
  address: 1,
  businessName: 1,
  businessDescription: 1,
  role: 1,
  sellerStatus: 1,
  sellerSuspended: 1,
  banned: 1,
  rejectionReason: 1,
  sellerAppliedAt: 1,
  createdAt: 1,
};

const users = () => db.collection('user');
export const sellerApplications = () => db.collection('sellerApplications');

function requiredText(value: unknown, name: string, min: number, max: number) {
  const text = str(value);
  if (!text) throw new ServiceError(`${name} is required.`, 400);
  if (text.length < min || text.length > max) {
    throw new ServiceError(`${name} must be ${min}-${max} characters.`, 400);
  }
  return text;
}

function optionalText(value: unknown, name: string, max: number) {
  if (value === undefined || value === null || value === '') return null;
  const text = str(value);
  if (!text || text.length > max) {
    throw new ServiceError(`${name} must be text of at most ${max} characters.`, 400);
  }
  return text;
}

function statusOf(user: WithId<Document>, fallback?: unknown): ApplicationStatus {
  if (user.banned) return 'banned';
  if (user.sellerSuspended) return 'suspended';

  const status = user.sellerStatus ?? fallback;
  if (
    status === 'pending' ||
    status === 'approved' ||
    status === 'rejected'
  ) {
    return status;
  }
  return 'none';
}

function serializeDocuments(value: unknown, includeDownloadUrls: boolean) {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item): Document[] => {
    if (typeof item === 'string') {
      return includeDownloadUrls
        ? [{ name: 'Verification document', downloadUrl: item }]
        : [{ name: 'Verification document' }];
    }
    if (!item || typeof item !== 'object') return [];

    const raw = item as Record<string, unknown>;
    const name = typeof raw.name === 'string' ? raw.name : 'Verification document';
    const publicId = typeof raw.publicId === 'string' ? raw.publicId : '';
    const format = typeof raw.format === 'string' ? raw.format : '';
    const resourceType =
      raw.resourceType === 'raw' ? 'raw' : ('image' as const);

    const safe: Document = {
      name,
      format: format || null,
      bytes: Number(raw.bytes ?? 0),
      uploadedAt: raw.uploadedAt ?? null,
    };

    if (includeDownloadUrls && publicId) {
      const url = signedDocumentUrl({
        name,
        publicId,
        format: format || 'pdf',
        resourceType,
        bytes: Number(raw.bytes ?? 0),
        uploadedAt: raw.uploadedAt instanceof Date ? raw.uploadedAt : new Date(),
      });
      if (url) safe.downloadUrl = url;
    }

    return [safe];
  });
}

function serializeApplication(
  application: WithId<Document> | Document | null,
  user: WithId<Document>,
  includeDownloadUrls: boolean,
) {
  const status = statusOf(user, application?.status);

  return {
    id: application ? String(application._id ?? '') : String(user._id),
    sellerId: String(user._id),
    applicant: {
      name: user.name ?? '',
      email: user.email ?? '',
      phone: user.phone ?? null,
      image: user.image ?? null,
    },
    businessName: application?.businessName ?? user.businessName ?? null,
    businessDescription:
      application?.businessDescription ?? user.businessDescription ?? null,
    nidNumber: application?.nidNumber ?? null,
    address: application?.address ?? user.address ?? null,
    nidOrDocument: serializeDocuments(
      application?.nidOrDocument ?? application?.documents ?? user.documents,
      includeDownloadUrls,
    ),
    documents: serializeDocuments(
      application?.nidOrDocument ?? application?.documents ?? user.documents,
      includeDownloadUrls,
    ),
    status,
    rejectionReason: application?.rejectionReason ?? user.rejectionReason ?? null,
    reviewedBy: application?.reviewedBy ?? null,
    reviewedAt: application?.reviewedAt ?? null,
    appliedAt:
      application?.createdAt ?? user.sellerAppliedAt ?? user.createdAt ?? null,
    createdAt: application?.createdAt ?? user.createdAt ?? null,
  };
}

async function findUser(userId: string) {
  const doc = await users().findOne(
    { _id: toObjectId(userId) },
    { projection: USER_FIELDS },
  );
  if (!doc) throw new ServiceError('User not found.', 404);
  return doc;
}

/** POST /api/seller/apply — the authenticated user is always the applicant. */
export async function createSellerApplication(
  userId: string,
  body: Record<string, unknown>,
) {
  const user = await findUser(userId);

  if (user.role === 'admin') {
    throw new ServiceError('Admin accounts cannot apply to become sellers.', 403);
  }
  if (user.banned || user.sellerSuspended) {
    throw new ServiceError('This account cannot submit a seller application.', 403);
  }
  if (user.role === 'seller' && statusOf(user) === 'approved') {
    throw new ServiceError('This account is already an approved seller.', 409);
  }

  const existing = await sellerApplications().findOne({ userId: String(user._id) });
  if (existing && statusOf(user, existing.status) === 'pending') {
    throw new ServiceError('A seller application is already pending.', 409);
  }
  // A seller signup can succeed while the application POST fails. In that case
  // the account is pending but no application document exists yet, so allow the
  // applicant to complete the second step instead of locking them out.

  const businessName = requiredText(body.businessName, 'Business name', 2, 120);
  const businessDescription = requiredText(
    body.businessDescription,
    'Business description',
    10,
    1000,
  );
  const address = requiredText(
    body.businessAddress ?? body.address,
    'Business address',
    5,
    200,
  );
  const phone = requiredText(body.phone, 'Phone number', 5, 30);
  const nidNumber = optionalText(body.nidNumber, 'NID number', 50);

  if (body.termsAccepted !== true) {
    throw new ServiceError('You must accept the terms and conditions.', 400);
  }

  const document: VerificationDocument = await uploadVerificationDocument(
    body.document,
    String(user._id),
    body.documentName,
  );

  const duplicateEmail = await sellerApplications().findOne({
    email: String(user.email ?? '').toLowerCase(),
    userId: { $ne: String(user._id) },
  });
  if (duplicateEmail) {
    throw new ServiceError('An application already exists for this email.', 409);
  }

  const now = new Date();
  const application: Document = {
    userId: String(user._id),
    email: String(user.email ?? '').toLowerCase(),
    businessName,
    businessDescription,
    nidNumber,
    address,
    nidOrDocument: [document],
    documents: [document],
    status: 'pending',
    rejectionReason: null,
    reviewedBy: null,
    reviewedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  let previous: WithId<Document> | null = existing ?? null;

  try {
    return await withConsistentWrites(async (session) => {
      await sellerApplications().replaceOne(
        { userId: String(user._id) },
        application,
        { upsert: true, session },
      );

      await users().updateOne(
        { _id: user._id },
        {
          $set: {
            role: 'seller',
            sellerStatus: 'pending',
            sellerSuspended: false,
            rejectionReason: null,
            sellerAppliedAt: now,
            phone,
            address,
            businessName,
            businessDescription,
            updatedAt: now,
          },
        },
        { session },
      );

      const updated = await findUser(String(user._id));
      return {
        application: serializeApplication(application, updated, false),
      };
    });
  } catch (error) {
    // Standalone fallback: compensate if the second write failed.
    if (previous) {
      const { _id, ...restore } = previous;
      await sellerApplications().replaceOne({ _id }, restore);
    } else {
      await sellerApplications().deleteOne({ userId: String(user._id) });
    }
    throw error;
  }
}

/** GET /api/seller/application-status */
export async function getMyApplication(userId: string) {
  const user = await findUser(userId);
  const application = await sellerApplications().findOne({
    userId: String(user._id),
  });

  const source =
    application ??
    (statusOf(user) !== 'none'
      ? {
          _id: user._id,
          businessName: user.businessName,
          businessDescription: user.businessDescription,
          address: user.address,
          documents: user.documents,
          status: user.sellerStatus,
          rejectionReason: user.rejectionReason,
          createdAt: user.sellerAppliedAt ?? user.createdAt,
        }
      : null);

  return {
    status: statusOf(user, application?.status),
    application: source
      ? serializeApplication(source, user, false)
      : null,
  };
}

/** Admin-only application detail with short-lived signed document URLs. */
export async function loadAdminApplication(userId: string) {
  const user = await findUser(userId);
  const application = await sellerApplications().findOne({
    userId: String(user._id),
  });

  const source =
    application ??
    {
      _id: user._id,
      businessName: user.businessName,
      businessDescription: user.businessDescription,
      address: user.address,
      documents: user.documents,
      nidNumber: user.nidNumber,
      status: user.sellerStatus,
      rejectionReason: user.rejectionReason,
      createdAt: user.sellerAppliedAt ?? user.createdAt,
    };

  return serializeApplication(source, user, true);
}

export function applicationPatchForAction(
  action: string,
  adminId: string,
  reason?: string,
): Document {
  const reviewedAt = new Date();

  switch (action) {
    case 'approve':
      return {
        status: 'approved',
        reviewedBy: adminId,
        reviewedAt,
        rejectionReason: null,
      };
    case 'reject':
      return {
        status: 'rejected',
        reviewedBy: adminId,
        reviewedAt,
        rejectionReason: reason?.trim() || null,
      };
    case 'suspend':
      return { status: 'suspended' };
    case 'reactivate':
    case 'unsuspend':
      return { status: 'approved' };
    case 'reconsider':
      return {
        status: 'pending',
        reviewedBy: null,
        reviewedAt: null,
        rejectionReason: null,
      };
    case 'ban':
      return { banned: true };
    case 'unban':
      return { banned: false };
    default:
      return {};
  }
}

export async function updateApplicationAfterAction(
  userId: ObjectId | string,
  patch: Document,
  session?: ClientSession,
) {
  const next = { ...patch, updatedAt: new Date() };
  const result = await sellerApplications().updateOne(
    { userId: String(userId) },
    { $set: next },
    { session },
  );

  if (result.matchedCount === 0) {
    // Legacy sellers only have data on the user document. Create a compatible
    // application so future moderation writes update both collections.
    const user = await users().findOne(
      { _id: typeof userId === 'string' ? ObjectIdValue.createFromHexString(userId) : userId },
      { projection: USER_FIELDS },
    );
    if (!user) return;

    await sellerApplications().insertOne(
      {
        userId: String(user._id),
        email: String(user.email ?? '').toLowerCase(),
        businessName: user.businessName ?? null,
        businessDescription: user.businessDescription ?? null,
        address: user.address ?? null,
        nidNumber: null,
        nidOrDocument: [],
        documents: [],
        status: user.sellerStatus ?? 'pending',
        rejectionReason: user.rejectionReason ?? null,
        reviewedBy: null,
        reviewedAt: null,
        createdAt: user.sellerAppliedAt ?? user.createdAt ?? new Date(),
        ...next,
      },
      { session },
    );
  }
}
