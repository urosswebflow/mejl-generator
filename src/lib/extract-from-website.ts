import { crawlWebsite, type CrawledPage } from "@/lib/website-crawler";

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const IGNORED_EMAIL_SUFFIXES = [
  "@example.com",
  "@sentry.io",
  "@wixpress.com",
  "@wix.com",
  "@facebook.com",
  "@instagram.com",
  "@twitter.com",
  "@youtube.com",
  "@google.com",
  "@googleusercontent.com",
  "@png",
  "@jpg",
  "@jpeg",
  "@gif",
  "@webp",
  "@svg",
];

const PREFERRED_LOCAL_PARTS = [
  "info",
  "kontakt",
  "contact",
  "office",
  "mail",
  "prodaja",
  "support",
  "admin",
];

const INVALID_OWNER_VALUES = [
  "nije pronađen",
  "nije pronadjen",
  "n/a",
  "-",
  "/",
];

const INVALID_OWNER_WORDS = new Set([
  "google",
  "facebook",
  "instagram",
  "twitter",
  "linkedin",
  "youtube",
  "whatsapp",
  "viber",
  "email",
  "telefon",
  "phone",
  "info",
  "kontakt",
  "contact",
  "admin",
  "support",
  "office",
  "prodaja",
  "mail",
  "adresa",
  "address",
  "radno",
  "vreme",
  "ponedeljak",
  "utorak",
  "sreda",
  "četvrtak",
  "petak",
  "subota",
  "nedelja",
]);

const OWNER_LABELS = [
  "vlasnik",
  "direktor",
  "osnivač",
  "osnivac",
  "osnivačka",
  "osnivacka",
  "preduzetnik",
  "odgovorno lice",
  "generalni direktor",
  "izvršni direktor",
  "izvrsni direktor",
  "owner",
  "ceo",
  "founder",
  "co-founder",
  "cofounder",
  "director",
  "managing director",
  "president",
  "proprietor",
];

export type WebsiteExtraction = {
  email: string | null;
  owner: string | null;
};

function decodeHtmlEntities(value: string) {
  return value
    .replaceAll("&#64;", "@")
    .replaceAll("&#x40;", "@")
    .replaceAll("&commat;", "@");
}

function htmlToText(html: string) {
  return decodeHtmlEntities(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isValidBusinessEmail(email: string) {
  const normalized = email.trim().toLowerCase();

  if (!normalized.includes("@")) {
    return false;
  }

  if (normalized.length > 254) {
    return false;
  }

  if (IGNORED_EMAIL_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) {
    return false;
  }

  if (
    normalized.includes("noreply") ||
    normalized.includes("no-reply") ||
    normalized.includes("donotreply")
  ) {
    return false;
  }

  return true;
}

function uniqueEmails(emails: string[]) {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const email of emails) {
    const normalized = email.trim().toLowerCase();

    if (!isValidBusinessEmail(normalized) || seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    result.push(normalized);
  }

  return result;
}

function extractEmailsFromHtml(html: string) {
  const decoded = decodeHtmlEntities(html);
  const found: string[] = [];

  for (const match of decoded.matchAll(/mailto:([^"'>\s?]+)/gi)) {
    const raw = match[1]?.split("?")[0]?.trim();

    if (raw) {
      found.push(raw);
    }
  }

  const regexMatches = decoded.match(EMAIL_REGEX) || [];
  found.push(...regexMatches);

  return uniqueEmails(found);
}

function pickBestEmail(emails: string[]) {
  if (emails.length === 0) {
    return null;
  }

  for (const localPart of PREFERRED_LOCAL_PARTS) {
    const match = emails.find((email) => email.startsWith(`${localPart}@`));

    if (match) {
      return match;
    }
  }

  return emails[0] || null;
}

function normalizeOwnerCandidate(value: string) {
  return value
    .replace(/\([^)]*\)/g, " ")
    .replace(/[|,;].*$/, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isValidOwnerName(name: string) {
  const trimmed = normalizeOwnerCandidate(name);

  if (trimmed.length < 2 || trimmed.length > 60) {
    return false;
  }

  if (INVALID_OWNER_VALUES.includes(trimmed.toLowerCase())) {
    return false;
  }

  const parts = trimmed.split(/\s+/);

  if (parts.length < 1 || parts.length > 4) {
    return false;
  }

  if (
    !parts.every((part) =>
      /^[A-ZČĆŠĐŽ][a-zčćšđž]{1,}(?:-[A-ZČĆŠĐŽ][a-zčćšđž]{1,})?$/.test(part)
    )
  ) {
    return false;
  }

  if (parts.some((part) => INVALID_OWNER_WORDS.has(part.toLowerCase()))) {
    return false;
  }

  return true;
}

function extractOwnerFromText(text: string) {
  const labels = OWNER_LABELS.map((label) =>
    label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  ).join("|");

  const pattern = new RegExp(
    `(?:${labels})\\s*[:\-–—]?\\s*([A-ZČĆŠĐŽ][a-zčćšđž]+(?:\\s+[A-ZČĆŠĐŽ][a-zčćšđž]+){0,3})`,
    "gi"
  );

  for (const match of text.matchAll(pattern)) {
    const candidate = normalizeOwnerCandidate(match[1] || "");

    if (isValidOwnerName(candidate)) {
      return candidate;
    }
  }

  return null;
}

function collectJsonLdNodes(value: unknown, nodes: unknown[] = []) {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonLdNodes(item, nodes);
    }

    return nodes;
  }

  if (!value || typeof value !== "object") {
    return nodes;
  }

  nodes.push(value);

  for (const nested of Object.values(value)) {
    collectJsonLdNodes(nested, nodes);
  }

  return nodes;
}

function extractOwnerFromJsonLd(html: string) {
  for (const match of html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  )) {
    const raw = match[1]?.trim();

    if (!raw) {
      continue;
    }

    try {
      const parsed = JSON.parse(raw) as unknown;
      const nodes = collectJsonLdNodes(parsed);

      for (const node of nodes) {
        if (!node || typeof node !== "object") {
          continue;
        }

        const record = node as Record<string, unknown>;
        const typeValue = record["@type"];
        const types = Array.isArray(typeValue)
          ? typeValue.map(String)
          : [String(typeValue || "")];

        if (types.some((type) => /person/i.test(type))) {
          const name =
            typeof record.name === "string" ? normalizeOwnerCandidate(record.name) : "";

          if (isValidOwnerName(name)) {
            return name;
          }
        }

        for (const key of ["founder", "employee", "author"]) {
          const value = record[key];

          if (typeof value === "string") {
            const name = normalizeOwnerCandidate(value);

            if (isValidOwnerName(name)) {
              return name;
            }
          }

          if (value && typeof value === "object" && !Array.isArray(value)) {
            const nested = value as Record<string, unknown>;
            const name =
              typeof nested.name === "string"
                ? normalizeOwnerCandidate(nested.name)
                : "";

            if (isValidOwnerName(name)) {
              return name;
            }
          }
        }
      }
    } catch {
      continue;
    }
  }

  return null;
}

function extractOwnerFromHtml(html: string) {
  const fromJsonLd = extractOwnerFromJsonLd(html);

  if (fromJsonLd) {
    return fromJsonLd;
  }

  return extractOwnerFromText(htmlToText(html));
}

function extractFromPages(pages: CrawledPage[]): WebsiteExtraction {
  const allEmails: string[] = [];

  for (const page of pages) {
    allEmails.push(...extractEmailsFromHtml(page.html));
  }

  for (const page of pages) {
    const owner = extractOwnerFromHtml(page.html);

    if (owner) {
      return {
        email: pickBestEmail(allEmails),
        owner,
      };
    }
  }

  return {
    email: pickBestEmail(allEmails),
    owner: null,
  };
}

export async function extractFromWebsite(
  websiteUrl: string
): Promise<WebsiteExtraction> {
  const pages = await crawlWebsite(websiteUrl);

  if (pages.length === 0) {
    return { email: null, owner: null };
  }

  return extractFromPages(pages);
}
