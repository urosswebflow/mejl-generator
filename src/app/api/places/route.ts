import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/api-auth";
import { geocodeCity } from "@/lib/google-geocode";
import { parseLeadLimit } from "@/lib/limits";
import {
  createPlacesCollector,
  detectCategory,
  getNearbyKeyword,
  getNearbyPlaceType,
  runGridNearbySearch,
  type PlaceResult,
} from "@/lib/places-search";
import { buildGoogleMapsUrl } from "@/lib/google-maps-url";
import { parseSearchFilters } from "@/lib/search-filters";
import { normalizeText } from "@/lib/text-normalize";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

async function buildLeads(filteredPlaces: PlaceResult[], city: string) {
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
  const nearbyKeyword = getNearbyKeyword(profession, category);
  const nearbyPlaceType = getNearbyPlaceType(category);

  const collector = createPlacesCollector(
    apiKey,
    city,
    profession,
    category,
    cityBounds,
    filters,
    limit
  );

  const grid = await runGridNearbySearch(
    apiKey,
    cityBounds,
    nearbyKeyword,
    collector,
    limit,
    nearbyPlaceType
  );

  const filteredPlaces = collector.acceptedPlaces();
  const leads = await buildLeads(filteredPlaces, city);

  return NextResponse.json({
    leads,
    count: leads.length,
    requested: limit,
    queriesUsed: grid.cells.length,
    filters,
    stats: {
      rawCount: collector.seenCount(),
      filteredCount: collector.contextCount(),
      returnedCount: leads.length,
      websiteFilterDeferred: false,
      websiteFilterApplied: filters.websiteFilter !== "any",
      nearbyPlaceType,
      extractEmail: filters.extractEmail,
      grid: {
        cols: grid.cols,
        rows: grid.rows,
        cellCount: grid.cells.length,
        widthKm: Number(grid.widthKm.toFixed(2)),
        heightKm: Number(grid.heightKm.toFixed(2)),
      },
    },
  });
}
