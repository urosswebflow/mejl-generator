import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/api-auth";
import { geocodeCity } from "@/lib/google-geocode";
import { parseLeadLimit } from "@/lib/limits";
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
  computePlacesReturnLimit,
  parseSearchFilters,
  passesReviewFilter,
} from "@/lib/search-filters";
import { normalizeText } from "@/lib/text-normalize";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

function finalizeReviewFilteredPlaces(
  places: PlaceResult[],
  limit: number,
  reviewsMin: number | null,
  reviewsMax: number | null
) {
  return places
    .sort(
      (a, b) => (b.user_ratings_total || 0) - (a.user_ratings_total || 0)
    )
    .filter((place) =>
      passesReviewFilter(
        place.user_ratings_total || 0,
        reviewsMin,
        reviewsMax
      )
    )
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
  const returnLimit = computePlacesReturnLimit(limit, filters);

  const allPlacesMap = new Map<string, PlaceResult>();
  const collector = createPlacesCollector(
    allPlacesMap,
    city,
    profession,
    category,
    cityBounds
  );

  if (nearbyPlaceType) {
    await runGridNearbySearch(
      apiKey,
      cityBounds,
      nearbyKeyword,
      collector,
      collectionTarget,
      nearbyPlaceType
    );
  }

  if (collector.filteredCount() < collectionTarget) {
    await runTextSearchQueries(apiKey, queries, collector, collectionTarget);
  }

  if (collector.filteredCount() < collectionTarget) {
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

  const filteredPlaces = finalizeReviewFilteredPlaces(
    baseFiltered,
    returnLimit,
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
      returnLimit,
      websiteFilterDeferred: filters.websiteFilter !== "any",
      nearbyPlaceType,
      extractEmail: filters.extractEmail,
    },
  });
}
