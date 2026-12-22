/**
 * Account bans are stored on the real `banned` field. Keep this check in one
 * place so checkout cannot drift back to a non-existent field.
 */
export function isBannedAccount(
  account: object | null | undefined,
): boolean {
  if (!account || !('banned' in account)) return false;
  return Boolean((account as { banned?: unknown }).banned);
}

/**
 * Captures the listing details that must remain available after the listing is
 * later edited or removed. Only valid HTTP(S) image URLs are snapshotted.
 */
export function getListingSnapshot(listing: object): {
  title: string;
  image: string | null;
} {
  const value = listing as {
    title?: unknown;
    images?: unknown;
  };

  const title =
    typeof value.title === 'string' && value.title.trim()
      ? value.title.trim()
      : 'Bechedaw Listing';

  const firstImage = Array.isArray(value.images)
    ? value.images.find(
        (candidate): candidate is string =>
          typeof candidate === 'string' &&
          /^https?:\/\//i.test(candidate.trim()),
      )
    : null;

  const image = firstImage ? firstImage.trim() : null;

  return { title, image };
}
