import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServiceClient } from "@/lib/api-auth";
import { isCronAuthorized } from "@/lib/cron-auth";
import { processOutreachQueue } from "@/lib/outreach-engine";

export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = getSupabaseServiceClient();

  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase service role nije konfigurisan." },
      { status: 500 }
    );
  }

  try {
    const summaries = await processOutreachQueue(supabase);

    return NextResponse.json({
      success: true,
      summaries,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Outreach cron nije uspeo.";

    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}
