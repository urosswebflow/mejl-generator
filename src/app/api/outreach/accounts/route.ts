import { NextRequest, NextResponse } from "next/server";
import {
  getAuthedSupabaseClient,
  getUserFromRequest,
} from "@/lib/api-auth";
import { encryptSecret } from "@/lib/email-secrets";
import { ensureOutreachSettings } from "@/lib/outreach-engine";

function cleanValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function cleanEmail(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function parsePort(value: unknown, fallback: number) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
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

  const { data, error } = await supabase
    .from("sender_emails")
    .select("id,email,created_at,is_active,smtp_host,smtp_port,imap_host")
    .eq("user_id", user.id)
    .eq("kind", "outreach")
    .order("created_at", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    accounts: (data || []).map((item) => ({
      ...item,
      hasSmtp: Boolean(item.smtp_host),
    })),
  });
}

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
  const email = cleanEmail(body.email);
  const appPassword = typeof body.appPassword === "string" ? body.appPassword : "";

  if (!email || !isValidEmail(email)) {
    return NextResponse.json(
      { error: "Unesite ispravnu email adresu." },
      { status: 400 }
    );
  }

  if (!appPassword.trim()) {
    return NextResponse.json(
      { error: "Unesite Google App Password za ovaj nalog." },
      { status: 400 }
    );
  }

  let encrypted: string;

  try {
    encrypted = encryptSecret(appPassword.trim());
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "EMAIL_ENCRYPTION_KEY nije konfigurisan.",
      },
      { status: 500 }
    );
  }

  const smtpHost = cleanValue(body.smtpHost) || "smtp.gmail.com";
  const imapHost = cleanValue(body.imapHost) || "imap.gmail.com";
  const smtpPort = parsePort(body.smtpPort, 465);
  const imapPort = parsePort(body.imapPort, 993);

  const { data, error } = await supabase
    .from("sender_emails")
    .insert({
      user_id: user.id,
      email,
      kind: "outreach",
      is_active: true,
      smtp_host: smtpHost,
      smtp_port: smtpPort,
      smtp_secure: body.smtpSecure !== false,
      smtp_user: email,
      smtp_pass_encrypted: encrypted,
      imap_host: imapHost,
      imap_port: imapPort,
      imap_user: email,
      imap_pass_encrypted: encrypted,
    })
    .select("id,email,created_at,is_active,smtp_host,smtp_port,imap_host")
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json(
        { error: "Ovaj email je već dodat." },
        { status: 409 }
      );
    }

    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  await ensureOutreachSettings(supabase, user.id, data.id);

  return NextResponse.json({ account: data });
}

export async function DELETE(request: NextRequest) {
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

  const idFromQuery = request.nextUrl.searchParams.get("id")?.trim() || "";
  let id = idFromQuery;

  if (!id) {
    try {
      const body = await request.json();
      id = typeof body.id === "string" ? body.id.trim() : "";
    } catch {
      id = "";
    }
  }

  if (!id) {
    return NextResponse.json(
      { error: "Nedostaje ID email adrese." },
      { status: 400 }
    );
  }

  const { error } = await supabase
    .from("sender_emails")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id)
    .eq("kind", "outreach");

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
