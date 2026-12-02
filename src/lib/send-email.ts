import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { Resend } from "resend";
import {
  getResendClientForEmail,
  getResendAccounts,
} from "@/lib/resend-accounts";

export type SmtpAccountConfig = {
  email?: string;
  host: string;
  port: number;
  user: string;
  pass: string;
  secure: boolean;
  imapHost?: string | null;
  imapPort?: number | null;
  imapSecure?: boolean;
  imapUser?: string | null;
  imapPass?: string | null;
  sentFolder?: string | null;
};

export type SendEmailParams = {
  from: string;
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  tags?: { name: string; value: string }[];
  inReplyToHeader?: string | null;
  referencesHeader?: string | null;
  account?: SmtpAccountConfig;
};

function getEnvSmtpConfig() {
  const host = process.env.SMTP_HOST?.trim() || "";
  const user = process.env.SMTP_USER?.trim() || "";
  const pass = process.env.SMTP_PASS ?? "";
  const port = Number.parseInt(process.env.SMTP_PORT || "465", 10) || 465;
  const secure = process.env.SMTP_SECURE !== "false";

  if (!host || !user || !pass) {
    throw new Error(
      "SMTP nije konfigurisan. Dodaj SMTP_HOST, SMTP_USER i SMTP_PASS u .env.local."
    );
  }

  return { host, port, user, pass, secure: Boolean(secure) };
}

function getEnvImapConfig() {
  const host = process.env.IMAP_HOST?.trim() || "";
  const user = process.env.IMAP_USER?.trim() || process.env.SMTP_USER?.trim() || "";
  const pass = process.env.IMAP_PASS ?? process.env.SMTP_PASS ?? "";
  const port = Number.parseInt(process.env.IMAP_PORT || "993", 10) || 993;

  if (!host || !user || !pass) {
    return null;
  }

  return { host, port, user, pass };
}

export function envSmtpAsAccount(): SmtpAccountConfig {
  const smtp = getEnvSmtpConfig();
  const imap = getEnvImapConfig();

  return {
    host: smtp.host,
    port: smtp.port,
    user: smtp.user,
    pass: smtp.pass,
    secure: smtp.secure,
    imapHost: imap?.host || null,
    imapPort: imap?.port || null,
    imapUser: imap?.user || null,
    imapPass: imap?.pass || null,
    sentFolder: process.env.IMAP_SENT_FOLDER?.trim() || null,
  };
}

async function buildRawRfc822(mail: {
  from: string;
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  messageId?: string | null;
  inReplyToHeader?: string | null;
  referencesHeader?: string | null;
}) {
  const compiler = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "unix",
  });

  const info = await compiler.sendMail({
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    replyTo: mail.replyTo,
    messageId: mail.messageId || undefined,
    inReplyTo: mail.inReplyToHeader || undefined,
    references: mail.referencesHeader || undefined,
  });

  return info.message as Buffer;
}

async function resolveSentMailbox(client: ImapFlow, configured?: string | null) {
  if (configured?.trim()) {
    return configured.trim();
  }

  const envConfigured = process.env.IMAP_SENT_FOLDER?.trim();

  if (envConfigured) {
    return envConfigured;
  }

  const mailboxes = await client.list();
  const sentSpecial = mailboxes.find((mailbox) => mailbox.specialUse === "\\Sent");

  if (sentSpecial?.path) {
    return sentSpecial.path;
  }

  const sentByName = mailboxes.find((mailbox) =>
    /(^|[./])(sent|sent items|sent messages)$/i.test(mailbox.path)
  );

  return sentByName?.path || "[Gmail]/Sent Mail";
}

async function appendToSentFolder(raw: Buffer, account: SmtpAccountConfig) {
  const host = account.imapHost?.trim();
  const user = account.imapUser?.trim() || account.user;
  const pass = account.imapPass ?? account.pass;
  const port = account.imapPort || 993;

  if (!host || !user || !pass) {
    return;
  }

  const client = new ImapFlow({
    host,
    port,
    secure: account.imapSecure ?? port !== 143,
    auth: {
      user,
      pass,
    },
    logger: false,
  });

  try {
    await client.connect();
    const mailbox = await resolveSentMailbox(client, account.sentFolder);
    await client.append(mailbox, raw, ["\\Seen"]);
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

function smtpErrorMessage(error: unknown, providerLabel: string) {
  if (!(error instanceof Error)) {
    return `${providerLabel} SMTP nije uspeo da pošalje mejl.`;
  }

  const code =
    "code" in error && typeof error.code === "string" ? error.code : "";
  const response =
    "response" in error && typeof error.response === "string"
      ? error.response
      : "";

  if (code === "EAUTH" || /auth/i.test(error.message) || /535/.test(response)) {
    return `${providerLabel} SMTP prijava nije uspela. Proveri app password i da je IMAP/SMTP uključen.`;
  }

  if (code === "ECONNECTION" || code === "ETIMEDOUT" || code === "ESOCKET") {
    return `Nije uspela veza sa ${providerLabel} SMTP serverom.`;
  }

  return error.message || `${providerLabel} SMTP nije uspeo da pošalje mejl.`;
}

export async function sendEmail(params: SendEmailParams) {
  const account = params.account || envSmtpAsAccount();
  const from = params.from.trim();
  const accountAddress = (account.email || account.user).toLowerCase();
  const isEnvAccount = !params.account;

  if (from.toLowerCase() !== accountAddress && isEnvAccount) {
    throw new Error(
      `${from} nema povezan SMTP nalog. Poveži ga u Podešavanjima (lozinka/App Password).`
    );
  }

  if (from.toLowerCase() !== accountAddress) {
    throw new Error(
      `SMTP šalje samo sa ${accountAddress}. Izaberi taj nalog kao pošiljaoca.`
    );
  }

  const transporter = nodemailer.createTransport({
    host: account.host,
    port: account.port,
    secure: account.secure,
    requireTLS: !account.secure,
    auth: {
      user: account.user,
      pass: account.pass,
    },
  });

  const providerLabel = account.host;

  try {
    const info = await transporter.sendMail({
      from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      replyTo: params.replyTo,
      inReplyTo: params.inReplyToHeader || undefined,
      references: params.referencesHeader || undefined,
    });

    try {
      const raw = await buildRawRfc822({
        from,
        to: params.to,
        subject: params.subject,
        text: params.text,
        replyTo: params.replyTo,
        messageId: info.messageId,
        inReplyToHeader: params.inReplyToHeader,
        referencesHeader: params.referencesHeader,
      });

      await appendToSentFolder(raw, account);
    } catch (error) {
      console.error("IMAP Sent copy failed:", error);
    }

    return {
      id: info.messageId || null,
    };
  } catch (error) {
    throw new Error(smtpErrorMessage(error, providerLabel));
  }
}

export async function fetchReceivedEmail(params: {
  senderEmail: string;
  receivedEmailId: string;
}) {
  const resolved = getResendClientForEmail(params.senderEmail);

  if (!resolved) {
    throw new Error("Nije pronađen Resend nalog za primljeni mejl.");
  }

  const { data, error } = await resolved.client.emails.receiving.get(
    params.receivedEmailId
  );

  if (error || !data) {
    throw new Error(error?.message || "Resend nije vratio primljeni mejl.");
  }

  return data;
}

export function verifyResendWebhook(params: {
  payload: string;
  webhookId: string;
  webhookTimestamp: string;
  webhookSignature: string;
}) {
  const accounts = getResendAccounts();
  const secrets = accounts
    .map((account) => account.webhookSecret)
    .filter((secret): secret is string => Boolean(secret));

  if (secrets.length === 0) {
    throw new Error("Nijedan RESEND webhook secret nije konfigurisan.");
  }

  let lastError: unknown = null;

  for (const webhookSecret of secrets) {
    try {
      const resend = new Resend(accounts[0]?.apiKey);
      return resend.webhooks.verify({
        payload: params.payload,
        webhookSecret,
        headers: {
          id: params.webhookId,
          timestamp: params.webhookTimestamp,
          signature: params.webhookSignature,
        },
      });
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Webhook verifikacija nije uspela.");
}
