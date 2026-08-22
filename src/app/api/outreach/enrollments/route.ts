import { NextRequest, NextResponse } from "next/server";
import {
  getAuthedSupabaseClient,
  getUserFromRequest,
} from "@/lib/api-auth";

export async function GET(request: NextRequest) {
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

  const searchId = request.nextUrl.searchParams.get("searchId") || "";

  if (!searchId) {
    return NextResponse.json(
      { error: "Nedostaje searchId." },
      { status: 400 }
    );
  }

  const { data, error } = await supabase
    .from("outreach_enrollments")
    .select(
      "id,search_id,recipient_email,lead_index,lead_place_id,lead_key,status,stop_reason,current_step,email_1_sent_at,email_2_sent_at,email_3_sent_at,email_4_sent_at"
    )
    .eq("user_id", user.id)
    .eq("search_id", searchId);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ enrollments: data || [] });
}
