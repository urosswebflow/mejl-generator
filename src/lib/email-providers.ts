export type EmailProviderId =
  | "gmail"
  | "titan"
  | "godaddy"
  | "hostinger"
  | "zoho_eu"
  | "zoho"
  | "outlook"
  | "yahoo"
  | "icloud"
  | "custom";

export type EmailProviderPreset = {
  id: EmailProviderId;
  label: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  passwordHint: string;
};

export const EMAIL_PROVIDER_PRESETS: EmailProviderPreset[] = [
  {
    id: "gmail",
    label: "Gmail / Google Workspace",
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecure: true,
    imapHost: "imap.gmail.com",
    imapPort: 993,
    passwordHint:
      "Google App Password (myaccount.google.com/apppasswords, potrebna verifikacija u 2 koraka).",
  },
  {
    id: "titan",
    label: "Titan",
    smtpHost: "smtp.titan.email",
    smtpPort: 465,
    smtpSecure: true,
    imapHost: "imap.titan.email",
    imapPort: 993,
    passwordHint: "Lozinka Titan sandučeta (ista kao za Titan webmail).",
  },
  {
    id: "godaddy",
    label: "GoDaddy Professional Email",
    smtpHost: "smtpout.secureserver.net",
    smtpPort: 465,
    smtpSecure: true,
    imapHost: "imap.secureserver.net",
    imapPort: 993,
    passwordHint: "Lozinka GoDaddy email sandučeta (ista kao za webmail).",
  },
  {
    id: "hostinger",
    label: "Hostinger Mail",
    smtpHost: "smtp.hostinger.com",
    smtpPort: 465,
    smtpSecure: true,
    imapHost: "imap.hostinger.com",
    imapPort: 993,
    passwordHint: "Lozinka Hostinger email sandučeta.",
  },
  {
    id: "zoho_eu",
    label: "Zoho Mail (EU)",
    smtpHost: "smtp.zoho.eu",
    smtpPort: 465,
    smtpSecure: true,
    imapHost: "imap.zoho.eu",
    imapPort: 993,
    passwordHint: "Zoho lozinka ili App Password ako je uključen 2FA.",
  },
  {
    id: "zoho",
    label: "Zoho Mail (global)",
    smtpHost: "smtp.zoho.com",
    smtpPort: 465,
    smtpSecure: true,
    imapHost: "imap.zoho.com",
    imapPort: 993,
    passwordHint: "Zoho lozinka ili App Password ako je uključen 2FA.",
  },
  {
    id: "outlook",
    label: "Outlook / Microsoft 365",
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpSecure: false,
    imapHost: "outlook.office365.com",
    imapPort: 993,
    passwordHint:
      "Radi samo ako je za nalog dozvoljen SMTP AUTH (mnogi Microsoft nalozi ga blokiraju).",
  },
  {
    id: "yahoo",
    label: "Yahoo Mail",
    smtpHost: "smtp.mail.yahoo.com",
    smtpPort: 465,
    smtpSecure: true,
    imapHost: "imap.mail.yahoo.com",
    imapPort: 993,
    passwordHint: "Yahoo App Password.",
  },
  {
    id: "icloud",
    label: "iCloud Mail",
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpSecure: false,
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    passwordHint: "Apple app-specific password.",
  },
];

export const EMAIL_PROVIDER_OPTIONS: { id: EmailProviderId | "auto"; label: string }[] = [
  { id: "auto", label: "Automatski (prepoznaj po domenu)" },
  ...EMAIL_PROVIDER_PRESETS.map((preset) => ({
    id: preset.id,
    label: preset.label,
  })),
  { id: "custom", label: "Drugi provajder (ručno SMTP/IMAP)" },
];

export function getProviderPreset(id: string | null | undefined) {
  return EMAIL_PROVIDER_PRESETS.find((preset) => preset.id === id) || null;
}

export function providerLabel(id: string | null | undefined) {
  if (id === "custom") {
    return "Custom SMTP";
  }

  return getProviderPreset(id)?.label || "";
}

export function providerFromSmtpHost(host: string | null | undefined) {
  const normalized = host?.trim().toLowerCase() || "";

  if (!normalized) {
    return null;
  }

  const preset = EMAIL_PROVIDER_PRESETS.find(
    (item) => item.smtpHost === normalized
  );

  return preset ? preset.id : ("custom" as const);
}

const FREE_MAIL_DOMAINS: Record<string, EmailProviderId> = {
  "gmail.com": "gmail",
  "googlemail.com": "gmail",
  "outlook.com": "outlook",
  "hotmail.com": "outlook",
  "live.com": "outlook",
  "msn.com": "outlook",
  "yahoo.com": "yahoo",
  "ymail.com": "yahoo",
  "icloud.com": "icloud",
  "me.com": "icloud",
  "mac.com": "icloud",
  "zoho.com": "zoho",
  "zohomail.eu": "zoho_eu",
};

export function providerFromEmailDomain(domain: string) {
  return FREE_MAIL_DOMAINS[domain.trim().toLowerCase()] || null;
}

export function providerFromMxHost(mxHost: string): EmailProviderId | null {
  const host = mxHost.trim().toLowerCase().replace(/\.$/, "");

  if (host.endsWith("google.com") || host.endsWith("googlemail.com")) {
    return "gmail";
  }

  if (host.endsWith("titan.email")) {
    return "titan";
  }

  if (host.endsWith("secureserver.net")) {
    return "godaddy";
  }

  if (host.endsWith("hostinger.com")) {
    return "hostinger";
  }

  if (host.endsWith("zoho.eu")) {
    return "zoho_eu";
  }

  if (host.endsWith("zoho.com")) {
    return "zoho";
  }

  if (host.endsWith("outlook.com") || host.endsWith("office365.com")) {
    return "outlook";
  }

  if (host.endsWith("yahoodns.net")) {
    return "yahoo";
  }

  if (host.endsWith("icloud.com")) {
    return "icloud";
  }

  return null;
}
