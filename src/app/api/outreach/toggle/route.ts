import { NextRequest, NextResponse } from "next/server";
import {
  getAuthedSupabaseClient,
  getUserFromRequest,
} from "@/lib/api-auth";
import { setSearchOutreachEnabled } from "@/lib/outreach-engine";

export async function POST(request: NextRequest) {
  const { user, error: authError } = await getUserFromRequest(request);

  if (!user) {
    return NextResponse.json({ error: authError }, { status: 401 });
  }

  const supabase = getAuthedSupabaseClient(request);

  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase nije konfigurisan." },
      { status: 500 }
    );
  }

  const body = await request.json();
  const searchId = typeof body.searchId === "string" ? body.searchId.trim() : "";
  const enabled = body.enabled === true;

  if (!searchId) {
    return NextResponse.json(
      { error: "Nedostaje searchId." },
      { status: 400 }
    );
  }

  try {
    const search = await setSearchOutreachEnabled(supabase, {
      userId: user.id,
      searchId,
      enabled,
    });

    return NextResponse.json({ search });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Toggle nije uspeo.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
