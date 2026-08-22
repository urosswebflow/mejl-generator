import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/api-auth";
import { geocodeCity } from "@/lib/google-geocode";
import { parseLeadLimit } from "@/lib/limits";
import {
  fetchPlaceWebsite,
  passesWebsiteFilter,
} from "@/lib/place-details";
import {
  buildSearchQueries,
  createPlacesCollector,
  detectCategory,
  filterPlaces,
  getNearbyKeyword,
  getNearbyPlaceType,
  runGridNearbySearch,
  runTextSearchQueries,
  type PlaceResult,
} from "@/lib/places-search";
import { buildGoogleMapsUrl } from "@/lib/google-maps-url";
import {
  computeCollectionTarget,
  parseSearchFilters,
  passesReviewFilter,
} from "@/lib/search-filters";
import { normalizeText } from "@/lib/text-normalize";

export const maxDuration = 120;
export const dynamic = "force-dynamic";

const WEBSITE_CHECK_CONCURRENCY = 8;

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>
) {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => worker())
  );

  return results;
}

async function finalizeFilteredPlaces(
  apiKey: string,
  places: PlaceResult[],
  limit: number,
  websiteFilter: "any" | "required" | "forbidden",
  reviewsMin: number | null,
  reviewsMax: number | null
) {
  const reviewFiltered = places
    .sort(
      (a, b) => (b.user_ratings_total || 0) - (a.user_ratings_total || 0)
    )
    .filter((place) =>
      passesReviewFilter(
        place.user_ratings_total || 0,
        reviewsMin,
        reviewsMax
      )
    );

  if (websiteFilter === "any") {
    return reviewFiltered.slice(0, limit);
  }

  const websiteMultiplier = websiteFilter === "required" ? 10 : 4;
  const scanPool = reviewFiltered.slice(
    0,
    Math.min(reviewFiltered.length, limit * websiteMultiplier)
  );

  const checked = await mapWithConcurrency(
    scanPool,
    WEBSITE_CHECK_CONCURRENCY,
    async (place) => {
      if (!place.place_id) {
        return { place, passes: false };
      }

      const { hasWebsite } = await fetchPlaceWebsite(apiKey, place.place_id);

      return {
        place,
        passes: passesWebsiteFilter(hasWebsite, websiteFilter),
      };
    }
  );

  return checked
    .filter((entry) => entry.passes)
    .map((entry) => entry.place)
    .slice(0, limit);
}

async function buildLeads(
  filteredPlaces: PlaceResult[],
  city: string
) {
  const leads = [];

  for (const place of filteredPlaces) {
    const address = place.formatted_address || city;

    leads.push({
      placeId: place.place_id || "",
      name: place.name,
      address,
      googleMapsUrl: buildGoogleMapsUrl({
        placeId: place.place_id,
        name: place.name,
        address,
        lat: place.geometry?.location?.lat,
        lng: place.geometry?.location?.lng,
      }),
      email: "",
      owner: "",
      reviews: place.user_ratings_total || 0,
      rating: place.rating || null,
    });
  }

  return leads;
}

export async function GET(request: NextRequest) {
  const { user, error: authError } = await getUserFromRequest(request);

  if (!user) {
    return NextResponse.json({ error: authError }, { status: 401 });
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY;

  if (!apiKey) {
    return NextResponse.json(
      { error: "Google Maps API key nije pronađen." },
      { status: 500 }
    );
  }

  const searchParams = request.nextUrl.searchParams;

  const profession = searchParams.get("profession")?.trim() || "";
  const city = searchParams.get("city")?.trim() || "";
  const country = searchParams.get("country")?.trim() || "";
  const limit = parseLeadLimit(searchParams.get("limit"));
  const filters = parseSearchFilters({
    websiteFilter: searchParams.get("websiteFilter"),
    reviewsMin: searchParams.get("reviewsMin"),
    reviewsMax: searchParams.get("reviewsMax"),
    extractEmail: searchParams.get("extractEmail"),
  });

  if (!profession || !city || !country) {
    return NextResponse.json(
      { error: "Unesite delatnost, grad i državu." },
      { status: 400 }
    );
  }

  if (limit === null) {
    return NextResponse.json(
      { error: "Unesite ispravan broj firmi (ceo broj veći od 0)." },
      { status: 400 }
    );
  }

  const cityBounds = await geocodeCity(apiKey, city, country);

  if (!cityBounds) {
    return NextResponse.json(
      {
        error: `Lokacija "${city}, ${country}" nije pronađena. Proverite grad i državu.`,
      },
      { status: 400 }
    );
  }

  const category = detectCategory(normalizeText(profession));
  const queries = buildSearchQueries(profession, city);
  const nearbyKeyword = getNearbyKeyword(profession, category);
  const nearbyPlaceType = getNearbyPlaceType(category);
  const collectionTarget = computeCollectionTarget(limit, filters);

  const allPlacesMap = new Map<string, PlaceResult>();
  const collector = createPlacesCollector(
    allPlacesMap,
    city,
    profession,
    category,
    cityBounds
  );

  await runTextSearchQueries(apiKey, queries, collector, collectionTarget);

  let gridUsed = false;

  if (collector.filteredCount() < collectionTarget || nearbyPlaceType) {
    gridUsed = true;
    await runGridNearbySearch(
      apiKey,
      cityBounds,
      nearbyKeyword,
      collector,
      collectionTarget,
      nearbyPlaceType
    );
  }

  const rawCount = allPlacesMap.size;
  const baseFiltered = filterPlaces(
    Array.from(allPlacesMap.values()),
    city,
    profession,
    category,
    cityBounds
  );

  const filteredPlaces = await finalizeFilteredPlaces(
    apiKey,
    baseFiltered,
    limit,
    filters.websiteFilter,
    filters.reviewsMin,
    filters.reviewsMax
  );

  const leads = await buildLeads(filteredPlaces, city);

  return NextResponse.json({
    leads,
    count: leads.length,
    requested: limit,
    queriesUsed: queries.length,
    filters,
    stats: {
      rawCount,
      filteredCount: baseFiltered.length,
      returnedCount: leads.length,
      collectionTarget,
      gridUsed,
      nearbyPlaceType,
      extractEmail: filters.extractEmail,
    },
  });
}
