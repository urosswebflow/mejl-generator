import { promises as dns } from "dns";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { decryptSecret } from "@/lib/email-secrets";
import {
  getProviderPreset,
  providerFromEmailDomain,
  providerFromMxHost,
  providerFromSmtpHost,
  providerLabel,
  type EmailProviderId,
} from "@/lib/email-providers";
import type { SmtpAccountConfig } from "@/lib/send-email";

const CONNECT_TIMEOUT_MS = 15000;
const MX_TIMEOUT_MS = 5000;

export type MailServerSettings = {
  provider: EmailProviderId;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  username: string;
};

export type SenderEmailCredentialsRow = {
  email: string;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean | null;
  smtp_user: string | null;
  smtp_pass_encrypted: string | null;
  imap_host: string | null;
  imap_port: number | null;
  imap_user: string | null;
  imap_pass_encrypted: string | null;
};

export const SENDER_EMAIL_CREDENTIAL_COLUMNS =
  "smtp_host,smtp_port,smtp_secure,smtp_user,smtp_pass_encrypted,imap_host,imap_port,imap_user,imap_pass_encrypted";

function cleanValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function parsePort(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function isValidPort(port: number | null): port is number {
  return port !== null && port > 0 && port < 65536;
}

export function imapSecureForPort(port: number) {
  return port !== 143;
}

export function readPasswordFromBody(body: Record<string, unknown>) {
  const raw =
    typeof body.password === "string"
      ? body.password
      : typeof body.appPassword === "string"
        ? body.appPassword
        : "";

  return raw.trim();
}

function withTimeout<T>(promise: Promise<T>, ms: number) {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("timeout")), ms)
    ),
  ]);
}

export async function detectEmailProvider(email: string) {
  const domain = email.split("@").pop()?.trim().toLowerCase() || "";

  if (!domain) {
    return null;
  }

  const known = providerFromEmailDomain(domain);

  if (known) {
    return known;
  }

  for (const host of await resolveMxHosts(domain)) {
    const provider = providerFromMxHost(host);

    if (provider) {
      return provider;
    }
  }

  return null;
}

async function resolveMxHosts(domain: string) {
  try {
    const records = await withTimeout(dns.resolveMx(domain), MX_TIMEOUT_MS);

    return [...records]
      .sort((a, b) => a.priority - b.priority)
      .map((record) => record.exchange);
  } catch {
    return resolveMxHostsOverHttps(domain);
  }
}

async function resolveMxHostsOverHttps(domain: string) {
  try {
    const response = await fetch(
      `https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=MX`,
      { signal: AbortSignal.timeout(MX_TIMEOUT_MS) }
    );
    const data = (await response.json()) as {
      Answer?: { type: number; data: string }[];
    };

    return (data.Answer || [])
      .filter((answer) => answer.type === 15)
      .map((answer) => {
        const [priority, host] = answer.data.trim().split(/\s+/);
        return { priority: Number(priority) || 0, host: host || "" };
      })
      .sort((a, b) => a.priority - b.priority)
      .map((record) => record.host);
  } catch {
    return [];
  }
}

export async function resolveMailServerSettings(
  email: string,
  body: Record<string, unknown>
): Promise<{ settings: MailServerSettings } | { error: string }> {
  const requested = cleanValue(body.provider) || "auto";

  if (requested === "custom") {
    const smtpHost = cleanValue(body.smtpHost).toLowerCase();
    const imapHost = cleanValue(body.imapHost).toLowerCase();
    const smtpPort = parsePort(body.smtpPort) ?? 465;
    const imapPort = parsePort(body.imapPort) ?? 993;

    if (!smtpHost || !imapHost) {
      return { error: "Unesi SMTP i IMAP server za custom provajdera." };
    }

    if (!isValidPort(smtpPort) || !isValidPort(imapPort)) {
      return { error: "SMTP/IMAP port nije ispravan." };
    }

    return {
      settings: {
        provider: "custom",
        smtpHost,
        smtpPort,
        smtpSecure:
          typeof body.smtpSecure === "boolean" ? body.smtpSecure : smtpPort === 465,
        imapHost,
        imapPort,
        username: cleanValue(body.username) || email,
      },
    };
  }

  const providerId =
    requested === "auto" ? await detectEmailProvider(email) : requested;
  const preset = getProviderPreset(providerId);

  if (!preset) {
    return {
      error:
        requested === "auto"
          ? `Nije prepoznat provajder za ${email}. Izaberi provajdera ručno ili "Drugi provajder".`
          : "Nepoznat email provajder.",
    };
  }

  return {
    settings: {
      provider: preset.id,
      smtpHost: preset.smtpHost,
      smtpPort: preset.smtpPort,
      smtpSecure: preset.smtpSecure,
      imapHost: preset.imapHost,
      imapPort: preset.imapPort,
      username: email,
    },
  };
}

function describeMailError(error: unknown, protocol: "SMTP" | "IMAP") {
  if (!(error instanceof Error)) {
    return `${protocol} veza nije uspela.`;
  }

  const record = error as Error & {
    code?: string;
    responseCode?: number;
    authenticationFailed?: boolean;
  };
  const code = typeof record.code === "string" ? record.code : "";

  if (
    record.authenticationFailed ||
    code === "EAUTH" ||
    record.responseCode === 535 ||
    /auth|credentials|login/i.test(error.message)
  ) {
    return `${protocol} prijava nije uspela. Proveri lozinku (ili App Password) i da je ${protocol} pristup dozvoljen.`;
  }

  if (
    ["ECONNECTION", "ETIMEDOUT", "ESOCKET", "ENOTFOUND", "ECONNREFUSED"].includes(
      code
    ) ||
    /timeout|timed out/i.test(error.message)
  ) {
    return `Nije uspela veza sa ${protocol} serverom. Proveri server i port.`;
  }

  return `${protocol}: ${error.message}`;
}

export async function verifyMailServer(
  settings: MailServerSettings,
  password: string
) {
  let smtpError: string | null = null;
  let imapError: string | null = null;

  const transporter = nodemailer.createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpSecure,
    requireTLS: !settings.smtpSecure,
    auth: { user: settings.username, pass: password },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: CONNECT_TIMEOUT_MS,
  });

  const imap = new ImapFlow({
    host: settings.imapHost,
    port: settings.imapPort,
    secure: imapSecureForPort(settings.imapPort),
    auth: { user: settings.username, pass: password },
    logger: false,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: CONNECT_TIMEOUT_MS,
  });
  imap.on("error", () => undefined);

  await Promise.all([
    transporter
      .verify()
      .catch((error: unknown) => {
        smtpError = describeMailError(error, "SMTP");
      })
      .finally(() => transporter.close()),
    imap
      .connect()
      .then(() => imap.logout())
      .catch((error: unknown) => {
        imapError = describeMailError(error, "IMAP");
        imap.close();
      }),
  ]);

  return {
    smtpOk: smtpError === null,
    imapOk: imapError === null,
    smtpError,
    imapError,
  };
}

export function mailServerColumns(
  settings: MailServerSettings,
  encryptedPassword: string
) {
  return {
    smtp_host: settings.smtpHost,
    smtp_port: settings.smtpPort,
    smtp_secure: settings.smtpSecure,
    smtp_user: settings.username,
    smtp_pass_encrypted: encryptedPassword,
    imap_host: settings.imapHost,
    imap_port: settings.imapPort,
    imap_user: settings.username,
    imap_pass_encrypted: encryptedPassword,
  };
}

export async function duplicateEmailMessage(
  supabase: SupabaseClient,
  userId: string,
  email: string,
  kind: "manual" | "outreach"
) {
  const { data } = await supabase
    .from("sender_emails")
    .select("kind")
    .eq("user_id", userId)
    .eq("email", email);

  const kinds = new Set((data || []).map((row) => row.kind as string));

  if (kinds.size > 0 && !kinds.has(kind)) {
    const label = kind === "outreach" ? "ručni" : "Outreach";

    return `Ovaj email je već dodat kao ${label} nalog. Da bi ista adresa radila i za ručno slanje i za Outreach, pokreni migraciju supabase/migrations/20261202_sender_emails_unique_per_kind.sql u Supabase SQL Editoru.`;
  }

  return "Ovaj email je već dodat.";
}

export function senderAccountSummary(row: {
  smtp_host?: string | null;
}) {
  const provider = providerFromSmtpHost(row.smtp_host);

  return {
    hasSmtp: Boolean(row.smtp_host),
    provider,
    providerLabel: providerLabel(provider),
  };
}

export function senderRowToSmtpConfig(
  row: SenderEmailCredentialsRow
): SmtpAccountConfig | null {
  if (!row.smtp_host || !row.smtp_user || !row.smtp_pass_encrypted) {
    return null;
  }

  const pass = decryptSecret(row.smtp_pass_encrypted);
  const imapPort = row.imap_port || 993;

  return {
    email: row.email,
    host: row.smtp_host,
    port: row.smtp_port || 465,
    user: row.smtp_user,
    pass,
    secure: row.smtp_secure !== false,
    imapHost: row.imap_host,
    imapPort,
    imapSecure: imapSecureForPort(imapPort),
    imapUser: row.imap_user || row.smtp_user,
    imapPass: row.imap_pass_encrypted
      ? decryptSecret(row.imap_pass_encrypted)
      : pass,
  };
}
