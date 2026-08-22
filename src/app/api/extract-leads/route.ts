import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/api-auth";
import { enrichLeadsFromWebsites } from "@/lib/enrich-leads";
import { normalizeLead, type Lead } from "@/lib/leads";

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

  let body: { leads?: Lead[] };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Neispravan JSON zahtev." },
      { status: 400 }
    );
  }

  const inputLeads = Array.isArray(body.leads) ? body.leads.map(normalizeLead) : [];

  if (inputLeads.length === 0) {
    return NextResponse.json({ leads: [], enriched: 0 });
  }

  const enrichedLeads = await enrichLeadsFromWebsites(apiKey, inputLeads);
  const enrichedCount = enrichedLeads.filter(
    (lead) => lead.email.trim() || lead.owner.trim()
  ).length;

  return NextResponse.json({
    leads: enrichedLeads,
    enriched: enrichedCount,
    total: enrichedLeads.length,
  });
}
