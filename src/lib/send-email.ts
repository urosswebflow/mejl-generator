import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { Resend } from "resend";
import {
  getResendClientForEmail,
  getResendAccounts,
} from "@/lib/resend-accounts";

function getSmtpConfig() {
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

function getImapConfig() {
  const host = process.env.IMAP_HOST?.trim() || "";
  const user = process.env.IMAP_USER?.trim() || process.env.SMTP_USER?.trim() || "";
  const pass = process.env.IMAP_PASS ?? process.env.SMTP_PASS ?? "";
  const port = Number.parseInt(process.env.IMAP_PORT || "993", 10) || 993;

  if (!host || !user || !pass) {
    return null;
  }

  return { host, port, user, pass };
}

async function buildRawRfc822(mail: {
  from: string;
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  messageId?: string | null;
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
  });

  return info.message as Buffer;
}

async function resolveSentMailbox(client: ImapFlow) {
  const configured = process.env.IMAP_SENT_FOLDER?.trim();

  if (configured) {
    return configured;
  }

  const mailboxes = await client.list();
  const sentSpecial = mailboxes.find((mailbox) => mailbox.specialUse === "\\Sent");

  if (sentSpecial?.path) {
    return sentSpecial.path;
  }

  const sentByName = mailboxes.find((mailbox) =>
    /(^|[./])(sent|sent items|sent messages)$/i.test(mailbox.path)
  );

  return sentByName?.path || "Sent";
}

async function appendToSentFolder(raw: Buffer) {
  const imap = getImapConfig();

  if (!imap) {
    return;
  }

  const client = new ImapFlow({
    host: imap.host,
    port: imap.port,
    secure: true,
    auth: {
      user: imap.user,
      pass: imap.pass,
    },
    logger: false,
  });

  try {
    await client.connect();
    const mailbox = await resolveSentMailbox(client);
    await client.append(mailbox, raw, ["\\Seen"]);
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

function smtpErrorMessage(error: unknown) {
  if (!(error instanceof Error)) {
    return "Titan SMTP nije uspeo da pošalje mejl.";
  }

  const code =
    "code" in error && typeof error.code === "string" ? error.code : "";
  const response =
    "response" in error && typeof error.response === "string"
      ? error.response
      : "";

  if (code === "EAUTH" || /auth/i.test(error.message) || /535/.test(response)) {
    return "Titan SMTP prijava nije uspela. Proveri lozinku mailboxa, Enable Titan on Other Apps i da 2FA nije uključen.";
  }

  if (code === "ECONNECTION" || code === "ETIMEDOUT" || code === "ESOCKET") {
    return "Nije uspela veza sa Titan SMTP serverom. Proveri SMTP_HOST i port 465.";
  }

  return error.message || "Titan SMTP nije uspeo da pošalje mejl.";
}

export async function sendEmail(params: {
  from: string;
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  tags?: { name: string; value: string }[];
}) {
  const smtp = getSmtpConfig();
  const from = params.from.trim();
  const smtpUser = smtp.user.toLowerCase();

  if (from.toLowerCase() !== smtpUser) {
    throw new Error(
      `Titan SMTP šalje samo sa ${smtp.user}. Izaberi taj mejl kao pošiljaoca.`
    );
  }

  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: {
      user: smtp.user,
      pass: smtp.pass,
    },
  });

  try {
    const info = await transporter.sendMail({
      from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      replyTo: params.replyTo,
    });

    try {
      const raw = await buildRawRfc822({
        from,
        to: params.to,
        subject: params.subject,
        text: params.text,
        replyTo: params.replyTo,
        messageId: info.messageId,
      });

      await appendToSentFolder(raw);
    } catch (error) {
      console.error("IMAP Sent copy failed:", error);
    }

    return {
      id: info.messageId || null,
    };
  } catch (error) {
    throw new Error(smtpErrorMessage(error));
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
