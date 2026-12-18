import { ServiceError } from './admin-helpers.ts';

const IMGBB_ENDPOINT = 'https://api.imgbb.com/1/upload';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES = 5;
const MAX_URL_LENGTH = 2048;
const DATA_URL_PATTERN = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;

type ParsedImage =
  | { kind: 'url'; url: string }
  | { kind: 'upload'; base64: string; name: string };

function parseImage(value: unknown, name: string, index: number): ParsedImage {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ServiceError(`Image ${index + 1} must be a URL or an uploaded image.`, 400);
  }

  const text = value.trim();

  const data = text.match(DATA_URL_PATTERN);
  if (data) {
    const base64 = data[2].replace(/\s/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) {
      throw new ServiceError(`Image ${index + 1} is not valid base64 image data.`, 400);
    }
    const bytes = Math.floor((base64.length * 3) / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
    if (bytes > MAX_IMAGE_BYTES) {
      throw new ServiceError(`Image ${index + 1} must be ${MAX_IMAGE_BYTES / (1024 * 1024)}MB or smaller.`, 400);
    }
    return { kind: 'upload', base64, name: `${name}-${index + 1}` };
  }

  if (text.length <= MAX_URL_LENGTH && /^https?:\/\/\S+$/i.test(text)) {
    try {
      const parsed = new URL(text);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { kind: 'url', url: text };
      }
    } catch {
      // Fall through to the generic validation error.
    }
  }

  throw new ServiceError(
    'Images must be http(s) URLs or base64 PNG, JPEG, WEBP or GIF data.',
    400,
  );
}

async function uploadToImgbb(image: Extract<ParsedImage, { kind: 'upload' }>) {
  const key = process.env.IMGBB_API_KEY;
  if (!key) throw new ServiceError('Image upload is not configured.', 500);

  const body = new URLSearchParams({ key, image: image.base64, name: image.name });

  let response: Response;
  try {
    response = await fetch(IMGBB_ENDPOINT, { method: 'POST', body });
  } catch (err) {
    console.error('ImgBB request failed:', err);
    throw new ServiceError('Image upload failed. Please try again.', 502);
  }

  if (!response.ok) {
    console.error('ImgBB returned an error status:', response.status);
    throw new ServiceError('Image upload failed. Please try again.', 502);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ServiceError('Image upload returned an invalid response.', 502);
  }

  const result = payload as {
    success?: boolean;
    data?: { url?: unknown; display_url?: unknown };
  };
  const url = result.data?.url ?? result.data?.display_url;

  if (!result.success || typeof url !== 'string' || !url) {
    throw new ServiceError('Image upload failed. Please try again.', 502);
  }

  return url;
}

async function resolveImage(parsed: ParsedImage) {
  return parsed.kind === 'url' ? parsed.url : uploadToImgbb(parsed);
}

/** Validates every image before uploading, so one bad image cannot leave partial uploads. */
export async function normalizeImages(input: unknown, name = 'listing-image'): Promise<string[]> {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_IMAGES) {
    throw new ServiceError(`Provide between 1 and ${MAX_IMAGES} images.`, 400);
  }

  const parsed = input.map((value, index) => parseImage(value, name, index));
  return Promise.all(parsed.map(resolveImage));
}

/** Returns null when the caller wants to remove the current image. */
export async function normalizeImage(value: unknown, name: string): Promise<string | null> {
  if (value === null || value === '') return null;
  return resolveImage(parseImage(value, name, 0));
}
