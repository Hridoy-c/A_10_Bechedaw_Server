import { v2 as cloudinary } from 'cloudinary';

import { ServiceError } from './admin-helpers.ts';

export interface VerificationDocument {
  name: string;
  publicId: string;
  format: string;
  resourceType: 'image' | 'raw';
  bytes: number;
  uploadedAt: Date;
}

const MAX_BYTES = 5 * 1024 * 1024; // 5MB
const SIGNED_URL_TTL_SECONDS = 10 * 60; // 10 minutes

const ALLOWED: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
};

let configured = false;
function configure() {
  if (configured) return;
  // Works with CLOUDINARY_URL, or the three separate variables.
  if (process.env.CLOUDINARY_CLOUD_NAME) {
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
      secure: true,
    });
  } else {
    cloudinary.config({ secure: true });
  }
  configured = true;
}

function safeName(value: unknown, fallback: string) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const cleaned = raw.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 120);
  return cleaned || fallback;
}

/** Checks the real file bytes, not just the data-URL header. */
function matchesSignature(head: Buffer, format: string): boolean {
  const ascii = (from: number, to: number) =>
    head.subarray(from, to).toString('ascii');

  switch (format) {
    case 'pdf':
      return ascii(0, 4) === '%PDF';
    case 'png':
      return head[0] === 0x89 && ascii(1, 4) === 'PNG';
    case 'jpg':
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case 'webp':
      return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
    default:
      return false;
  }
}

/**
 * Uploads a base64 data URL as a PRIVATE (type: authenticated) asset.
 * The file can never be opened with a plain URL - only through signedDocumentUrl().
 */
export async function uploadVerificationDocument(
  file: unknown,
  userId: string,
  documentName?: unknown,
): Promise<VerificationDocument> {
  if (typeof file !== 'string' || !file.startsWith('data:')) {
    throw new ServiceError('Verification document is required.', 400);
  }

  const match = /^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(file);
  if (!match) throw new ServiceError('Invalid verification document.', 400);

  const mime = match[1].toLowerCase();
  const format = ALLOWED[mime];
  if (!format) {
    throw new ServiceError('Document must be a PDF, PNG, JPG or WEBP file.', 400);
  }

  const buffer = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
  const bytes = buffer.length;
  if (bytes === 0) throw new ServiceError('Verification document is empty.', 400);
  if (bytes > MAX_BYTES) {
    throw new ServiceError('Document must be 5MB or smaller.', 400);
  }

  // The file content must really be the type the header claims.
  if (!matchesSignature(buffer.subarray(0, 24), format)) {
    throw new ServiceError(
      `The file is not a valid ${format.toUpperCase()} document.`,
      400,
    );
  }

  configure();

  try {
    const result = await cloudinary.uploader.upload(file, {
      type: 'authenticated', // private - not publicly accessible
      resource_type: 'image', // images and PDFs
      folder: 'bechedaw/seller-verification',
      public_id: `${userId}-${Date.now()}`,
      overwrite: false,
      invalidate: true,
    });

    return {
      name: safeName(documentName, `verification-document.${format}`),
      publicId: result.public_id,
      format: result.format ?? format,
      resourceType: 'image',
      bytes: result.bytes ?? bytes,
      uploadedAt: new Date(),
    };
  } catch (error) {
    console.error('[verification-document] upload failed', error);
    throw new ServiceError('Could not upload the verification document. Please try again.', 502);
  }
}

/**
 * Short-lived signed download URL. Only call this for admin endpoints.
 * Returns null if it cannot be generated.
 */
export function signedDocumentUrl(doc: VerificationDocument): string | null {
  if (!doc?.publicId) return null;
  try {
    configure();
    const expiresAt = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    return cloudinary.utils.private_download_url(doc.publicId, doc.format || 'pdf', {
      resource_type: doc.resourceType || 'image',
      type: 'authenticated',
      expires_at: expiresAt,
      attachment: false,
    });
  } catch (error) {
    console.error('[verification-document] signing failed', error);
    return null;
  }
}