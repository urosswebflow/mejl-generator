import { NextRequest, NextResponse } from "next/server";
import {
  getAuthedSupabaseClient,
  getUserFromRequest,
} from "@/lib/api-auth";
import { encryptSecret } from "@/lib/email-secrets";
import {
  duplicateEmailMessage,
  mailServerColumns,
  readPasswordFromBody,
  resolveMailServerSettings,
  senderAccountSummary,
  verifyMailServer,
} from "@/lib/mail-account";
import { ensureOutreachSettings } from "@/lib/outreach-engine";

const ACCOUNT_COLUMNS =
  "id,email,created_at,is_active,smtp_host,smtp_port,imap_host";

function cleanEmail(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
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
    .select(ACCOUNT_COLUMNS)
    .eq("user_id", user.id)
    .eq("kind", "outreach")
    .order("created_at", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    accounts: (data || []).map((item) => ({
      ...item,
      ...senderAccountSummary(item),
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

  const body = (await request.json()) as Record<string, unknown>;
  const email = cleanEmail(body.email);
  const password = readPasswordFromBody(body);

  if (!email || !isValidEmail(email)) {
    return NextResponse.json(
      { error: "Unesite ispravnu email adresu." },
      { status: 400 }
    );
  }

  if (!password) {
    return NextResponse.json(
      { error: "Unesite lozinku ili App Password za ovaj nalog." },
      { status: 400 }
    );
  }

  const resolved = await resolveMailServerSettings(email, body);

  if ("error" in resolved) {
    return NextResponse.json({ error: resolved.error }, { status: 400 });
  }

  const check = await verifyMailServer(resolved.settings, password);

  if (!check.smtpOk || !check.imapOk) {
    return NextResponse.json(
      {
        error: [check.smtpError, check.imapError].filter(Boolean).join(" "),
        ...check,
      },
      { status: 400 }
    );
  }

  let encrypted: string;

  try {
    encrypted = encryptSecret(password);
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

  const { data, error } = await supabase
    .from("sender_emails")
    .insert({
      user_id: user.id,
      email,
      kind: "outreach",
      is_active: true,
      ...mailServerColumns(resolved.settings, encrypted),
    })
    .select(ACCOUNT_COLUMNS)
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json(
        { error: await duplicateEmailMessage(supabase, user.id, email, "outreach") },
        { status: 409 }
      );
    }

    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  await ensureOutreachSettings(supabase, user.id, data.id);

  return NextResponse.json({
    account: { ...data, ...senderAccountSummary(data) },
  });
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
