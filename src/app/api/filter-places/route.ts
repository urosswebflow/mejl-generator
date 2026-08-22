import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/api-auth";
import { filterLeadsByWebsite } from "@/lib/filter-leads-by-website";
import { parseLeadLimit } from "@/lib/limits";
import { normalizeLead, type Lead } from "@/lib/leads";
import { parseWebsiteFilter } from "@/lib/search-filters";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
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

  let body: {
    leads?: Lead[];
    websiteFilter?: string;
    limit?: number | string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Neispravan JSON zahtev." },
      { status: 400 }
    );
  }

  const websiteFilter = parseWebsiteFilter(body.websiteFilter);

  if (websiteFilter === "any") {
    const inputLeads = Array.isArray(body.leads)
      ? body.leads.map(normalizeLead)
      : [];
    const limit =
      parseLeadLimit(
        typeof body.limit === "number" ? String(body.limit) : body.limit ?? null
      ) ?? inputLeads.length;

    return NextResponse.json({
      leads: inputLeads.slice(0, limit),
      count: Math.min(inputLeads.length, limit),
    });
  }

  const limit = parseLeadLimit(
    typeof body.limit === "number" ? String(body.limit) : body.limit ?? null
  );

  if (limit === null) {
    return NextResponse.json(
      { error: "Unesite ispravan broj firmi (ceo broj veći od 0)." },
      { status: 400 }
    );
  }

  const inputLeads = Array.isArray(body.leads)
    ? body.leads.map(normalizeLead)
    : [];

  if (inputLeads.length === 0) {
    return NextResponse.json({ leads: [], count: 0 });
  }

  const filteredLeads = await filterLeadsByWebsite(
    apiKey,
    inputLeads,
    websiteFilter,
    limit
  );

  return NextResponse.json({
    leads: filteredLeads,
    count: filteredLeads.length,
    scanned: inputLeads.length,
  });
}
