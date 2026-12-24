export const LISTING_CONDITIONS = ['new', 'like-new', 'used', 'refurbished'] as const;
export const LISTING_STATUSES = ['pending', 'approved', 'rejected', 'sold'] as const;
export const LISTING_SORTS = ['newest', 'oldest', 'price-asc', 'price-desc', 'views', 'title'] as const;

export type ListingCondition = (typeof LISTING_CONDITIONS)[number];
export type ListingStatus = (typeof LISTING_STATUSES)[number];
export type ListingSort = (typeof LISTING_SORTS)[number];

export type ListingInput = Record<string, unknown>;

export type ListingView = {
  id: string;
  title: string;
  description: string;
  categoryId: string;
  categoryName: string;
  condition: ListingCondition;
  price: number;
  location: string;
  images: string[];
  status: ListingStatus;
  rejectionReason: string | null;
  views: number;
  createdAt: unknown;
  updatedAt: unknown;
};
