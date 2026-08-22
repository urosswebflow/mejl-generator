import { NextRequest, NextResponse } from "next/server";
import {
  getAuthedSupabaseClient,
  getUserFromRequest,
} from "@/lib/api-auth";
import { ensureOutreachSettings } from "@/lib/outreach-engine";
import { toSettingsSnapshot } from "@/lib/outreach-schedule";

function asInt(value: unknown, fallback: number) {
  const parsed =
    typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function asTime(value: unknown, fallback: string) {
  const raw = typeof value === "string" ? value.trim() : "";

  if (/^\d{2}:\d{2}(:\d{2})?$/.test(raw)) {
    return raw.slice(0, 5);
  }

  return fallback;
}

function asId(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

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

  const senderEmailId = request.nextUrl.searchParams.get("senderEmailId") || "";

  if (!senderEmailId) {
    return NextResponse.json(
      { error: "Nedostaje senderEmailId." },
      { status: 400 }
    );
  }

  const { data: account, error: accountError } = await supabase
    .from("sender_emails")
    .select("id")
    .eq("id", senderEmailId)
    .eq("user_id", user.id)
    .eq("kind", "outreach")
    .maybeSingle();

  if (accountError || !account) {
    return NextResponse.json(
      { error: "Outreach nalog nije pronađen." },
      { status: 404 }
    );
  }

  const row = await ensureOutreachSettings(supabase, user.id, senderEmailId);

  return NextResponse.json({ settings: toSettingsSnapshot(row) });
}

export async function PATCH(request: NextRequest) {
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
  const senderEmailId = asId(body.senderEmailId);

  if (!senderEmailId) {
    return NextResponse.json(
      { error: "Nedostaje senderEmailId." },
      { status: 400 }
    );
  }

  const { data: account, error: accountError } = await supabase
    .from("sender_emails")
    .select("id")
    .eq("id", senderEmailId)
    .eq("user_id", user.id)
    .eq("kind", "outreach")
    .maybeSingle();

  if (accountError || !account) {
    return NextResponse.json(
      { error: "Outreach nalog nije pronađen." },
      { status: 404 }
    );
  }

  await ensureOutreachSettings(supabase, user.id, senderEmailId);

  const patch = {
    daily_new_email_limit: Math.max(0, asInt(body.daily_new_email_limit, 10)),
    timezone:
      typeof body.timezone === "string" && body.timezone.trim()
        ? body.timezone.trim()
        : "Europe/Belgrade",
    send_from: asTime(body.send_from, "09:00"),
    send_until: asTime(body.send_until, "17:00"),
    delay_between_sends_minutes: Math.max(
      0,
      asInt(body.delay_between_sends_minutes, 15)
    ),
    send_weekends: body.send_weekends === true,
    email_1_template_id: asId(body.email_1_template_id),
    email_2_template_id: asId(body.email_2_template_id),
    email_3_template_id: asId(body.email_3_template_id),
    email_4_template_id: asId(body.email_4_template_id),
    email_2_delay_hours: Math.max(0, asInt(body.email_2_delay_hours, 48)),
    email_3_delay_hours: Math.max(0, asInt(body.email_3_delay_hours, 72)),
    email_4_delay_hours: Math.max(0, asInt(body.email_4_delay_hours, 96)),
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from("outreach_account_settings")
    .update(patch)
    .eq("sender_email_id", senderEmailId)
    .eq("user_id", user.id)
    .select("*")
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ settings: toSettingsSnapshot(data) });
}
