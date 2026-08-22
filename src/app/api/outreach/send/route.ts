import { NextRequest, NextResponse } from "next/server";
import {
  getAuthedSupabaseClient,
  getUserFromRequest,
} from "@/lib/api-auth";
import { sendOutreachStepNow } from "@/lib/outreach-engine";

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
  const leadIndex =
    typeof body.leadIndex === "number"
      ? body.leadIndex
      : Number.parseInt(String(body.leadIndex ?? ""), 10);

  if (!searchId || !Number.isFinite(leadIndex)) {
    return NextResponse.json(
      { error: "Nedostaje searchId ili leadIndex." },
      { status: 400 }
    );
  }

  try {
    const result = await sendOutreachStepNow({
      supabase,
      userId: user.id,
      searchId,
      leadIndex,
    });

    if (!result.sent) {
      return NextResponse.json(
        {
          error:
            result.reason === "daily_limit"
              ? "Dnevni limit novih thread-ova je dostignut."
              : result.reason === "outside_window"
                ? "Slanje je van sending window-a."
                : result.reason === "min_gap"
                  ? "Još nije prošao minimalni razmak između slanja."
                  : result.reason === "missing_template"
                    ? "Nedostaje Bez AI šablon za ovaj korak."
                    : "Ovaj korak trenutno nije spreman za slanje.",
          reason: result.reason,
        },
        { status: 409 }
      );
    }

    return NextResponse.json({ success: true, step: result.step });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Slanje nije uspelo.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
