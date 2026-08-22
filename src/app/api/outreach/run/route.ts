import { NextRequest, NextResponse } from "next/server";
import {
  getSupabaseServiceClient,
  getUserFromRequest,
} from "@/lib/api-auth";
import { processOutreachQueue } from "@/lib/outreach-engine";

export async function POST(request: NextRequest) {
  const { user, error: authError } = await getUserFromRequest(request);

  if (!user) {
    return NextResponse.json({ error: authError }, { status: 401 });
  }

  const supabase = getSupabaseServiceClient();

  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase service role nije konfigurisan." },
      { status: 500 }
    );
  }

  try {
    const summaries = await processOutreachQueue(supabase, user.id);

    return NextResponse.json({ success: true, summaries });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Outreach run nije uspeo.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
