import { getDistrictsForCity } from "@/lib/city-districts";
import {
  buildSearchGrid,
  gridSizeForLimit,
  haversineMeters,
  type CitySearchBounds,
  type GridCell,
} from "@/lib/geo";
import {
  detectCategory,
  getNearbyKeyword,
  getNearbyPlaceType,
  type ProfessionCategory,
} from "@/lib/profession-categories";
import { normalizeText } from "@/lib/text-normalize";

/** Google Text/Nearby Search dozvoljava do 3 stranice po upitu. */
export const MAX_PAGES_PER_QUERY = 2;
export const MAX_GRID_PAGES_PER_QUERY = 1;
export const MAX_SEARCH_QUERIES = 32;
export const MAX_TYPED_SEARCH_QUERIES = 8;
export const MAX_DISTRICTS = 8;
export const MAX_DISTRICT_PHRASES = 2;
export const GRID_SEARCH_CONCURRENCY = 8;
export const TEXT_SEARCH_CONCURRENCY = 4;

const PAGE_TOKEN_DELAY_MS = 1500;

export type PlaceResult = {
  place_id?: string;
  name?: string;
  formatted_address?: string;
  user_ratings_total?: number;
  rating?: number;
  types?: string[];
  geometry?: {
    location?: { lat?: number; lng?: number };
  };
};

function passesCityAddressFallback(place: PlaceResult, city: string) {
  const normalizedCity = normalizeText(city);
  const normalizedAddress = normalizeText(place.formatted_address || "");

  if (!normalizedCity || !normalizedAddress) {
    return false;
  }

  if (
    ["new york", "nyc", "new york city"].includes(normalizedCity)
  ) {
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
    return (
      haversineMeters(bounds.center, { lat, lng }) <= bounds.radiusMeters
    );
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

export function buildSearchQueries(profession: string, city: string) {
  const trimmedProfession = profession.trim();
  const trimmedCity = city.trim();
  const normalizedProfession = normalizeText(trimmedProfession);

  const queryPhrases = new Set<string>([
    `${trimmedProfession} ${trimmedCity}`,
    `${trimmedProfession} u ${trimmedCity}`,
    `${trimmedProfession} in ${trimmedCity}`,
  ]);

  const category = detectCategory(normalizedProfession);
  const corePhrases: string[] = [trimmedProfession];

  if (category) {
    for (const phrase of category.phrases) {
      queryPhrases.add(`${phrase} ${trimmedCity}`);
      queryPhrases.add(`${phrase} in ${trimmedCity}`);
      corePhrases.push(phrase);
    }
  } else {
    const genericPhrases = [
      `${trimmedProfession} blizu ${trimmedCity}`,
      `${trimmedProfession} near ${trimmedCity}`,
      `${trimmedProfession} usluge ${trimmedCity}`,
      `${trimmedProfession} firma ${trimmedCity}`,
      `${trimmedProfession} radnja ${trimmedCity}`,
      `${trimmedProfession} studio ${trimmedCity}`,
      `${trimmedProfession} salon ${trimmedCity}`,
      `${trimmedProfession} servis ${trimmedCity}`,
    ];

    for (const phrase of genericPhrases) {
      queryPhrases.add(phrase);
    }
  }

  if (/\bhotel\b|\bhoteli\b/.test(normalizedProfession)) {
    queryPhrases.add(`hotels in ${trimmedCity}`);
    queryPhrases.add(`hotel ${trimmedCity}`);
    queryPhrases.add(`hotels ${trimmedCity}`);
    queryPhrases.add(`boutique hotel ${trimmedCity}`);
    queryPhrases.add(`motel ${trimmedCity}`);
  }

  const districts = getDistrictsForCity(trimmedCity);
  const uniqueCore = [...new Set(corePhrases)].slice(0, MAX_DISTRICT_PHRASES + 1);

  for (const district of districts.slice(0, MAX_DISTRICTS)) {
    for (const phrase of uniqueCore.slice(0, MAX_DISTRICT_PHRASES)) {
      queryPhrases.add(`${phrase} ${district} ${trimmedCity}`);
      queryPhrases.add(`${phrase} ${district}`);
    }
  }

  return [...queryPhrases].slice(0, MAX_SEARCH_QUERIES);
}

async function fetchGooglePlacesPage(
  apiKey: string,
  query: string,
  pageToken?: string
) {
  const baseUrl = "https://maps.googleapis.com/maps/api/place/textsearch/json";

  const url = pageToken
    ? `${baseUrl}?pagetoken=${pageToken}&key=${apiKey}`
    : `${baseUrl}?query=${encodeURIComponent(query)}&key=${apiKey}`;

  const response = await fetch(url);
  return response.json();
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
) => Promise<{ status?: string; results?: PlaceResult[]; next_page_token?: string }>;

async function collectPaginatedResults(
  fetchPage: PaginatedFetcher,
  maxPages = MAX_PAGES_PER_QUERY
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
  addResults: (results: PlaceResult[]) => void;
  filteredCount: () => number;
};

export function createPlacesCollector(
  map: Map<string, PlaceResult>,
  city: string,
  profession: string,
  category: ProfessionCategory | null,
  bounds: CitySearchBounds
): PlacesCollector {
  return {
    addResults(results: PlaceResult[]) {
      for (const place of results) {
        if (place.place_id && !map.has(place.place_id)) {
          map.set(place.place_id, place);
        }
      }
    },
    filteredCount() {
      return filterPlaces(
        Array.from(map.values()),
        city,
        profession,
        category,
        bounds
      ).length;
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
    Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker())
  );
}

export async function runTextSearchQueries(
  apiKey: string,
  queries: string[],
  collector: PlacesCollector,
  targetCount: number,
  maxQueries = MAX_SEARCH_QUERIES
) {
  const selectedQueries = queries.slice(0, maxQueries);

  await runConcurrentTasks(
    selectedQueries,
    TEXT_SEARCH_CONCURRENCY,
    async (query) => {
      if (collector.filteredCount() >= targetCount) {
        return;
      }

      const results = await collectPaginatedResults(
        (pageToken) => fetchGooglePlacesPage(apiKey, query, pageToken),
        1
      );
      collector.addResults(results);
    },
    () => collector.filteredCount() >= targetCount
  );
}

export async function runGridNearbySearch(
  apiKey: string,
  bounds: CitySearchBounds,
  keyword: string,
  collector: PlacesCollector,
  targetCount: number,
  placeType?: string | null
) {
  const gridSize = gridSizeForLimit(targetCount, Boolean(placeType));
  const cells = buildSearchGrid(bounds.viewport, gridSize);

  await runConcurrentTasks(
    cells,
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
      collector.addResults(results);
    },
    () => collector.filteredCount() >= targetCount
  );
}

export { detectCategory, getNearbyKeyword, getNearbyPlaceType };
