export type WebsiteFilter = "any" | "required" | "forbidden";

export type SearchFilters = {
  websiteFilter: WebsiteFilter;
  reviewsMin: number | null;
  reviewsMax: number | null;
  extractEmail: boolean;
};

export function parseExtractEmail(value: string | null | undefined) {
  return value === "true" || value === "1";
}

export function parseWebsiteFilter(value: string | null | undefined): WebsiteFilter {
  if (value === "required" || value === "forbidden") {
    return value;
  }

  return "any";
}

export function parseReviewsBound(value: string | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  const parsed = Number.parseInt(trimmed, 10);

  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }

  return parsed;
}

export function passesReviewFilter(
  reviews: number,
  reviewsMin: number | null,
  reviewsMax: number | null
) {
  if (reviewsMin !== null && reviews < reviewsMin) {
    return false;
  }

  if (reviewsMax !== null && reviews > reviewsMax) {
    return false;
  }

  return true;
}

/** Koliko kandidata vratiti iz /api/places pre filtera za sajt (sajt ide u /api/filter-places). */
export function computePlacesReturnLimit(limit: number, filters: SearchFilters) {
  if (filters.websiteFilter === "any") {
    return limit;
  }

  return Math.min(limit * 4, 400);
}

function reviewFilterIsWide(filters: SearchFilters) {
  if (filters.reviewsMin === null || filters.reviewsMax === null) {
    return false;
  }

  return filters.reviewsMax - filters.reviewsMin >= 80;
}

/** Koliko mesta sakupiti pre review filtera. */
export function computeCollectionTarget(limit: number, filters: SearchFilters) {
  const returnLimit = computePlacesReturnLimit(limit, filters);

  if (reviewFilterIsWide(filters)) {
    return Math.min(returnLimit + 40, 260);
  }

  let multiplier = 1.5;

  if (filters.reviewsMin !== null || filters.reviewsMax !== null) {
    multiplier = 2;
  }

  return Math.min(Math.max(Math.ceil(returnLimit * multiplier), returnLimit + 20), 260);
}

export function parseSearchFilters(searchParams: {
  websiteFilter?: string | null;
  reviewsMin?: string | null;
  reviewsMax?: string | null;
  extractEmail?: string | null;
}): SearchFilters {
  const reviewsMin = parseReviewsBound(searchParams.reviewsMin ?? null);
  const reviewsMax = parseReviewsBound(searchParams.reviewsMax ?? null);

  if (
    reviewsMin !== null &&
    reviewsMax !== null &&
    reviewsMin > reviewsMax
  ) {
    return {
      websiteFilter: parseWebsiteFilter(searchParams.websiteFilter),
      reviewsMin: reviewsMax,
      reviewsMax: reviewsMin,
      extractEmail: parseExtractEmail(searchParams.extractEmail),
    };
  }

  return {
    websiteFilter: parseWebsiteFilter(searchParams.websiteFilter),
    reviewsMin,
    reviewsMax,
    extractEmail: parseExtractEmail(searchParams.extractEmail),
  };
}
