import {
  buildCitySearchGrid,
  haversineMeters,
  type CitySearchBounds,
  type CitySearchGrid,
  type GridCell,
} from "@/lib/geo";
import {
  fetchPlaceWebsite,
  passesWebsiteFilter,
} from "@/lib/place-details";
import {
  detectCategory,
  getNearbyKeyword,
  getNearbyPlaceType,
  type ProfessionCategory,
} from "@/lib/profession-categories";
import {
  passesReviewFilter,
  type SearchFilters,
} from "@/lib/search-filters";
import { normalizeText } from "@/lib/text-normalize";

/** Google Nearby Search: 1 stranica po kvadratu (do 20 rezultata). */
export const MAX_GRID_PAGES_PER_QUERY = 1;
export const GRID_SEARCH_CONCURRENCY = 8;

const PAGE_TOKEN_DELAY_MS = 1500;

export type PlaceResult = {
  place_id?: string;
  name?: string;
  formatted_address?: string;
  vicinity?: string;
  user_ratings_total?: number;
  rating?: number;
  types?: string[];
  geometry?: {
    location?: { lat?: number; lng?: number };
  };
};

function normalizePlace(place: PlaceResult): PlaceResult {
  return {
    ...place,
    formatted_address: place.formatted_address || place.vicinity,
  };
}

function passesCityAddressFallback(place: PlaceResult, city: string) {
  const normalizedCity = normalizeText(city);
  const normalizedAddress = normalizeText(place.formatted_address || "");

  if (!normalizedCity || !normalizedAddress) {
    return false;
  }

  if (["new york", "nyc", "new york city"].includes(normalizedCity)) {
    return (
      /\bnew york\b/.test(normalizedAddress) ||
      /\bmanhattan\b/.test(normalizedAddress) ||
      /\bbrooklyn\b/.test(normalizedAddress) ||
      /\bqueens\b/.test(normalizedAddress) ||
      /\bbronx\b/.test(normalizedAddress) ||
      /\bstaten island\b/.test(normalizedAddress) ||
      /\bny\b/.test(normalizedAddress)
    );
  }

  return normalizedAddress.includes(normalizedCity);
}

/** Gradski filter: udaljenost od centra grada (geokod), sa fallback na adresu. */
export function passesCityFilter(
  place: PlaceResult,
  city: string,
  bounds: CitySearchBounds
) {
  const lat = place.geometry?.location?.lat;
  const lng = place.geometry?.location?.lng;

  if (typeof lat === "number" && typeof lng === "number") {
    return haversineMeters(bounds.center, { lat, lng }) <= bounds.radiusMeters;
  }

  return passesCityAddressFallback(place, city);
}

function getContextKeywords(
  profession: string,
  category: ProfessionCategory | null
) {
  const keywords = new Set<string>();

  for (const word of normalizeText(profession).split(" ")) {
    if (word.length > 2) {
      keywords.add(word);
    }
  }

  if (category) {
    for (const phrase of category.phrases) {
      keywords.add(normalizeText(phrase));
      for (const word of normalizeText(phrase).split(" ")) {
        if (word.length > 2) {
          keywords.add(word);
        }
      }
    }

    for (const matcher of category.matchers) {
      keywords.add(normalizeText(matcher));
    }
  }

  return [...keywords];
}

function passesContextFilter(
  place: PlaceResult,
  profession: string,
  category: ProfessionCategory | null
) {
  const placeTypes = place.types || [];

  if (category?.irrelevantTypes?.some((type) => placeTypes.includes(type))) {
    return false;
  }

  if (category?.acceptTypes?.some((type) => placeTypes.includes(type))) {
    return true;
  }

  if (!category) {
    const normalizedProfession = normalizeText(profession);

    if (/\bhotel\b|\bhoteli\b|\bmotel\b/.test(normalizedProfession)) {
      if (placeTypes.some((type) => ["campground", "rv_park"].includes(type))) {
        return false;
      }

      if (placeTypes.includes("lodging")) {
        return true;
      }

      const searchableText = normalizeText(
        `${place.name || ""} ${place.formatted_address || ""}`
      );

      return /\bhotel\b|\bmotel\b|\binn\b|\blodge\b|\bhostel\b/.test(
        searchableText
      );
    }

    return true;
  }

  const searchableText = normalizeText(
    `${place.name || ""} ${place.formatted_address || ""}`
  );

  const keywords = getContextKeywords(profession, category);

  return keywords.some((keyword) => searchableText.includes(keyword));
}

export function filterPlaces(
  places: PlaceResult[],
  city: string,
  profession: string,
  category: ProfessionCategory | null,
  bounds: CitySearchBounds
) {
  return places.filter(
    (place) =>
      passesCityFilter(place, city, bounds) &&
      passesContextFilter(place, profession, category)
  );
}

async function fetchNearbyPlacesPage(
  apiKey: string,
  cell: GridCell,
  keyword: string,
  placeType?: string | null,
  pageToken?: string
) {
  const baseUrl = "https://maps.googleapis.com/maps/api/place/nearbysearch/json";

  if (pageToken) {
    const url = `${baseUrl}?pagetoken=${pageToken}&key=${apiKey}`;
    const response = await fetch(url);
    return response.json();
  }

  const url = new URL(baseUrl);
  url.searchParams.set("location", `${cell.lat},${cell.lng}`);
  url.searchParams.set("radius", String(cell.radiusMeters));
  url.searchParams.set("key", apiKey);

  if (placeType) {
    url.searchParams.set("type", placeType);
  }

  if (keyword.trim()) {
    url.searchParams.set("keyword", keyword.trim());
  }

  const response = await fetch(url.toString());
  return response.json();
}

type PaginatedFetcher = (
  pageToken?: string
) => Promise<{
  status?: string;
  results?: PlaceResult[];
  next_page_token?: string;
}>;

async function collectPaginatedResults(
  fetchPage: PaginatedFetcher,
  maxPages = MAX_GRID_PAGES_PER_QUERY
) {
  const results: PlaceResult[] = [];
  let nextPageToken: string | undefined;
  let pageIndex = 0;

  while (true) {
    if (nextPageToken) {
      await new Promise((resolve) => setTimeout(resolve, PAGE_TOKEN_DELAY_MS));
    }

    const data = await fetchPage(nextPageToken);
    const pageResults = (data.results || []) as PlaceResult[];

    if (data.status && data.status !== "OK" && data.status !== "ZERO_RESULTS") {
      break;
    }

    if (pageResults.length === 0) {
      break;
    }

    results.push(...pageResults);

    if (!data.next_page_token || pageIndex + 1 >= maxPages) {
      break;
    }

    nextPageToken = data.next_page_token;
    pageIndex += 1;
  }

  return results;
}

export type PlacesCollector = {
  considerResults: (results: PlaceResult[]) => Promise<void>;
  filteredCount: () => number;
  acceptedPlaces: () => PlaceResult[];
  seenCount: () => number;
  contextCount: () => number;
};

export function createPlacesCollector(
  apiKey: string,
  city: string,
  profession: string,
  category: ProfessionCategory | null,
  bounds: CitySearchBounds,
  filters: SearchFilters,
  targetCount: number
): PlacesCollector {
  const seen = new Set<string>();
  const accepted: PlaceResult[] = [];
  let contextMatches = 0;
  let acceptLock = Promise.resolve();

  async function tryAccept(place: PlaceResult) {
    const previous = acceptLock;
    let release = () => {};
    acceptLock = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;

    try {
      if (accepted.length >= targetCount) {
        return;
      }

      accepted.push(place);
    } finally {
      release();
    }
  }

  return {
    async considerResults(results) {
      for (const raw of results) {
        if (accepted.length >= targetCount) {
          return;
        }

        const place = normalizePlace(raw);

        if (!place.place_id || seen.has(place.place_id)) {
          continue;
        }

        seen.add(place.place_id);

        if (!passesCityFilter(place, city, bounds)) {
          continue;
        }

        if (!passesContextFilter(place, profession, category)) {
          continue;
        }

        contextMatches += 1;

        if (
          !passesReviewFilter(
            place.user_ratings_total || 0,
            filters.reviewsMin,
            filters.reviewsMax
          )
        ) {
          continue;
        }

        if (filters.websiteFilter !== "any") {
          const { hasWebsite } = await fetchPlaceWebsite(apiKey, place.place_id);

          if (!passesWebsiteFilter(hasWebsite, filters.websiteFilter)) {
            continue;
          }
        }

        await tryAccept(place);
      }
    },
    filteredCount() {
      return accepted.length;
    },
    acceptedPlaces() {
      return accepted.slice(0, targetCount);
    },
    seenCount() {
      return seen.size;
    },
    contextCount() {
      return contextMatches;
    },
  };
}

async function runConcurrentTasks<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
  shouldStop?: () => boolean
) {
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      if (shouldStop?.()) {
        return;
      }

      const currentIndex = nextIndex;
      nextIndex += 1;
      await worker(items[currentIndex]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () =>
      runWorker()
    )
  );
}

export async function runGridNearbySearch(
  apiKey: string,
  bounds: CitySearchBounds,
  keyword: string,
  collector: PlacesCollector,
  targetCount: number,
  placeType?: string | null
): Promise<CitySearchGrid> {
  const grid = buildCitySearchGrid(bounds.viewport, bounds.center);

  await runConcurrentTasks(
    grid.cells,
    GRID_SEARCH_CONCURRENCY,
    async (cell) => {
      if (collector.filteredCount() >= targetCount) {
        return;
      }

      const results = await collectPaginatedResults(
        (pageToken) =>
          fetchNearbyPlacesPage(apiKey, cell, keyword, placeType, pageToken),
        MAX_GRID_PAGES_PER_QUERY
      );
      await collector.considerResults(results);
    },
    () => collector.filteredCount() >= targetCount
  );

  return grid;
}

export { detectCategory, getNearbyKeyword, getNearbyPlaceType };
