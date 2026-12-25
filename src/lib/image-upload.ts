import { ServiceError } from "./admin-helpers.js";
import { configureCloudinary } from "./cloudinary.js";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES = 5;
const MAX_URL_LENGTH = 2048;

const DATA_URL_PATTERN =
  /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;

type ParsedImage =
  | { kind: 'url'; url: string }
  | { kind: 'upload'; dataUrl: string; name: string };

/** Detects the real image format from file bytes, not just the data-URL header. */
function detectImageType(base64: string): 'png' | 'jpeg' | 'webp' | 'gif' | null {
  // 32 base64 chars decode to 24 bytes, enough for every signature below.
  const head = Buffer.from(base64.slice(0, 32), 'base64');
  const ascii = (from: number, to: number) =>
    head.subarray(from, to).toString('ascii');

  if (head[0] === 0x89 && ascii(1, 4) === 'PNG') {
    return 'png';
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return 'jpeg';
  }
  if (ascii(0, 4) === 'GIF8') {
    return 'gif';
  }
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return 'webp';
  }

  return null;
}

function parseImage(value: unknown, name: string, index: number): ParsedImage {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ServiceError(
      `Image ${index + 1} must be a URL or an uploaded image.`,
      400,
    );
  }

  const text = value.trim();
  const data = text.match(DATA_URL_PATTERN);

  if (data) {
    const base64 = data[2].replace(/\s/g, '');

    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) {
      throw new ServiceError(`Image ${index + 1} is not valid base64 image data.`, 400);
    }

    // Verify actual magic bytes and normalize MIME type in case the file extension mismatched.
    const detectedType = detectImageType(base64);
    if (!detectedType) {
      throw new ServiceError(
        `Image ${index + 1} is not a valid PNG, JPEG, WEBP, or GIF image.`,
        400,
      );
    }

    const bytes =
      Math.floor((base64.length * 3) / 4) -
      (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);

    if (bytes > MAX_IMAGE_BYTES) {
      throw new ServiceError('Each image must be 5MB or smaller.', 400);
    }

    return {
      kind: 'upload',
      dataUrl: `data:image/${detectedType};base64,${base64}`,
      name: `${name}-${index + 1}`,
    };
  }

  if (text.length <= MAX_URL_LENGTH && /^https?:\/\/\S+$/i.test(text)) {
    try {
      const parsed = new URL(text);

      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { kind: 'url', url: text };
      }
    } catch {
      // Invalid URL
    }
  }

  throw new ServiceError(
    'Images must be http(s) URLs or base64 PNG, JPEG, WEBP or GIF data.',
    400,
  );
}

async function uploadToCloudinary(
  image: Extract<ParsedImage, { kind: 'upload' }>,
): Promise<string> {
  const cloudinary = configureCloudinary();

  try {
    const result = await cloudinary.uploader.upload(image.dataUrl, {
      folder: 'bechedaw/listings',
      resource_type: 'image',
    });

    return result.secure_url;
  } catch (error) {
    console.error('Cloudinary upload failed:', error);
    throw new ServiceError('Image upload failed. Please try again.', 502);
  }
}

async function resolveImage(parsed: ParsedImage): Promise<string> {
  return parsed.kind === 'url'
    ? parsed.url
    : uploadToCloudinary(parsed);
}

export async function normalizeImages(
  input: unknown,
  name = 'listing-image',
): Promise<string[]> {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_IMAGES) {
    throw new ServiceError(`Provide between 1 and ${MAX_IMAGES} images.`, 400);
  }

  const parsed = input.map((value, index) => parseImage(value, name, index));

  return Promise.all(parsed.map(resolveImage));
}

export async function normalizeImage(
  value: unknown,
  name: string,
): Promise<string | null> {
  if (value === null || value === '') return null;

  return resolveImage(parseImage(value, name, 0));
}