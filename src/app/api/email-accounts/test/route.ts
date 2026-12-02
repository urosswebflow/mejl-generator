import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/api-auth";
import { providerLabel } from "@/lib/email-providers";
import {
  readPasswordFromBody,
  resolveMailServerSettings,
  verifyMailServer,
} from "@/lib/mail-account";

function cleanEmail(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export async function POST(request: NextRequest) {
  const { user, error: authError } = await getUserFromRequest(request);

  if (!user) {
    return NextResponse.json({ error: authError }, { status: 401 });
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
      { error: "Unesite lozinku ili App Password." },
      { status: 400 }
    );
  }

  const resolved = await resolveMailServerSettings(email, body);

  if ("error" in resolved) {
    return NextResponse.json({ error: resolved.error }, { status: 400 });
  }

  const result = await verifyMailServer(resolved.settings, password);

  return NextResponse.json({
    provider: resolved.settings.provider,
    providerLabel: providerLabel(resolved.settings.provider),
    smtpHost: resolved.settings.smtpHost,
    imapHost: resolved.settings.imapHost,
    ...result,
  });
}
