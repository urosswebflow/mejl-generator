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

const SENDER_COLUMNS = "id,email,created_at,smtp_host";

function cleanEmail(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function envSmtpUser() {
  return process.env.SMTP_USER?.trim().toLowerCase() || "";
}

function withSummary<T extends { email: string; smtp_host?: string | null }>(
  row: T
) {
  const summary = senderAccountSummary(row);
  const usesEnvSmtp = !summary.hasSmtp && row.email === envSmtpUser();

  return {
    ...row,
    ...summary,
    canSend: summary.hasSmtp || usesEnvSmtp,
    usesEnvSmtp,
  };
}

async function buildCredentialColumns(
  email: string,
  body: Record<string, unknown>,
  password: string
) {
  const resolved = await resolveMailServerSettings(email, body);

  if ("error" in resolved) {
    return { error: resolved.error, status: 400 } as const;
  }

  const check = await verifyMailServer(resolved.settings, password);

  if (!check.smtpOk) {
    return { error: check.smtpError || "SMTP veza nije uspela.", status: 400 } as const;
  }

  try {
    return {
      columns: mailServerColumns(resolved.settings, encryptSecret(password)),
      warning: check.imapOk
        ? null
        : `${check.imapError} Slanje radi, ali se kopija neće čuvati u Sent folderu.`,
    } as const;
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "EMAIL_ENCRYPTION_KEY nije konfigurisan.",
      status: 500,
    } as const;
  }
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

  const kindParam = request.nextUrl.searchParams.get("kind");
  const kind = kindParam === "outreach" ? "outreach" : "manual";

  const { data, error } = await supabase
    .from("sender_emails")
    .select(SENDER_COLUMNS)
    .eq("user_id", user.id)
    .eq("kind", kind)
    .order("created_at", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ emails: (data || []).map(withSummary) });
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

  if (!email) {
    return NextResponse.json(
      { error: "Unesite email adresu." },
      { status: 400 }
    );
  }

  if (!isValidEmail(email)) {
    return NextResponse.json(
      { error: "Unesite ispravnu email adresu." },
      { status: 400 }
    );
  }

  let credentialColumns = {};
  let warning: string | null = null;

  if (password) {
    const built = await buildCredentialColumns(email, body, password);

    if ("error" in built) {
      return NextResponse.json({ error: built.error }, { status: built.status });
    }

    credentialColumns = built.columns;
    warning = built.warning;
  } else if (email !== envSmtpUser()) {
    return NextResponse.json(
      {
        error:
          "Unesi lozinku ili App Password za ovaj nalog da bi slanje sa njega radilo.",
      },
      { status: 400 }
    );
  }

  const { data, error } = await supabase
    .from("sender_emails")
    .insert({
      user_id: user.id,
      email,
      kind: "manual",
      ...credentialColumns,
    })
    .select(SENDER_COLUMNS)
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json(
        { error: await duplicateEmailMessage(supabase, user.id, email, "manual") },
        { status: 409 }
      );
    }

    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ email: withSummary(data), warning });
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

  const body = (await request.json()) as Record<string, unknown>;
  const id = typeof body.id === "string" ? body.id.trim() : "";
  const password = readPasswordFromBody(body);

  if (!id) {
    return NextResponse.json(
      { error: "Nedostaje ID email adrese." },
      { status: 400 }
    );
  }

  if (!password) {
    return NextResponse.json(
      { error: "Unesite lozinku ili App Password." },
      { status: 400 }
    );
  }

  const { data: existing, error: readError } = await supabase
    .from("sender_emails")
    .select("id,email")
    .eq("id", id)
    .eq("user_id", user.id)
    .eq("kind", "manual")
    .maybeSingle();

  if (readError || !existing) {
    return NextResponse.json(
      { error: "Email adresa nije pronađena." },
      { status: 404 }
    );
  }

  const built = await buildCredentialColumns(existing.email, body, password);

  if ("error" in built) {
    return NextResponse.json({ error: built.error }, { status: built.status });
  }

  const { data, error } = await supabase
    .from("sender_emails")
    .update(built.columns)
    .eq("id", id)
    .eq("user_id", user.id)
    .select(SENDER_COLUMNS)
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ email: withSummary(data), warning: built.warning });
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

  const body = await request.json();
  const id = typeof body.id === "string" ? body.id.trim() : "";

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
    .eq("kind", "manual");

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
