export const FETCH_TIMEOUT_MS = 8000;
export const MAX_HTML_BYTES = 500_000;
export const MAX_CRAWL_PAGES = 12;

export type PagePriority = "home" | "about" | "contact" | "other";

export type CrawledPage = {
  url: string;
  html: string;
  priority: PagePriority;
};

const SKIP_EXTENSIONS =
  /\.(?:pdf|jpg|jpeg|png|gif|webp|svg|zip|rar|doc|docx|xls|xlsx|ppt|pptx|mp3|mp4|avi|mov|css|js|json|xml)(?:[?#]|$)/i;

const ABOUT_PATH =
  /(?:^|\/)(?:o-nama|onama|about(?:-us)?|aboutus|o_nama|team|tim|ekipa|nasa-ekipa|our-team|company|firma)(?:\/|$|[?#])/i;

const CONTACT_PATH =
  /(?:^|\/)(?:kontakt|contact(?:-us)?|contactus|kontakti)(?:\/|$|[?#])/i;

const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (compatible; MejlGenerator/1.0; +https://example.com/bot)",
  Accept: "text/html,application/xhtml+xml",
};

export function normalizeWebsiteUrl(websiteUrl: string) {
  const trimmed = websiteUrl.trim();

  if (!trimmed) {
    return null;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return `https://${trimmed}`;
}

function normalizePageUrl(url: URL) {
  const normalized = new URL(url.href);
  normalized.hash = "";

  if (normalized.pathname.endsWith("/") && normalized.pathname.length > 1) {
    normalized.pathname = normalized.pathname.slice(0, -1);
  }

  return normalized.href;
}

function classifyPage(url: string, anchorText = "") {
  const pathAndQuery = `${url}${anchorText}`;

  if (CONTACT_PATH.test(url) || /\bkontakt\b|\bcontact\b/i.test(anchorText)) {
    return "contact" as const;
  }

  if (
    ABOUT_PATH.test(url) ||
    /\bo nama\b|\babout\b|\btim\b|\bteam\b|\bekipa\b/i.test(anchorText)
  ) {
    return "about" as const;
  }

  if (/(?:^|\/)(?:index|home)(?:\.html?)?(?:\/|$|[?#])/i.test(url)) {
    return "home" as const;
  }

  return "other" as const;
}

function priorityRank(priority: PagePriority) {
  if (priority === "home") return 0;
  if (priority === "about") return 1;
  if (priority === "contact") return 2;
  return 3;
}

export async function fetchPageHtml(url: string) {
  try {
    const response = await fetch(url, {
      headers: FETCH_HEADERS,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
    });

    if (!response.ok) {
      return null;
    }

    const contentType = response.headers.get("content-type") || "";

    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      return null;
    }

    return (await response.text()).slice(0, MAX_HTML_BYTES);
  } catch {
    return null;
  }
}

function extractInternalLinks(baseUrl: URL, html: string) {
  const links = new Map<string, PagePriority>();

  for (const match of html.matchAll(/<a\b[^>]*\bhref=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = match[1]?.trim();
    const anchorText = match[2]?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || "";

    if (!href || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) {
      continue;
    }

    let resolved: URL;

    try {
      resolved = new URL(href, baseUrl.href);
    } catch {
      continue;
    }

    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      continue;
    }

    if (resolved.hostname !== baseUrl.hostname) {
      continue;
    }

    if (SKIP_EXTENSIONS.test(resolved.pathname)) {
      continue;
    }

    const normalized = normalizePageUrl(resolved);
    const priority = classifyPage(`${resolved.pathname}${resolved.search}`, anchorText);
    const existing = links.get(normalized);

    if (!existing || priorityRank(priority) < priorityRank(existing)) {
      links.set(normalized, priority);
    }
  }

  return Array.from(links.entries())
    .map(([url, priority]) => ({ url, priority }))
    .sort(
      (a, b) =>
        priorityRank(a.priority) - priorityRank(b.priority) ||
        a.url.localeCompare(b.url)
    );
}

export async function crawlWebsite(websiteUrl: string): Promise<CrawledPage[]> {
  const normalizedUrl = normalizeWebsiteUrl(websiteUrl);

  if (!normalizedUrl) {
    return [];
  }

  let baseUrl: URL;

  try {
    baseUrl = new URL(normalizedUrl);
  } catch {
    return [];
  }

  const homeUrl = normalizePageUrl(baseUrl);
  const homeHtml = await fetchPageHtml(homeUrl);

  if (!homeHtml) {
    return [];
  }

  const pages: CrawledPage[] = [
    {
      url: homeUrl,
      html: homeHtml,
      priority: "home",
    },
  ];

  const discovered = extractInternalLinks(baseUrl, homeHtml).filter(
    (link) => link.url !== homeUrl
  );

  for (const link of discovered) {
    if (pages.length >= MAX_CRAWL_PAGES) {
      break;
    }

    const html = await fetchPageHtml(link.url);

    if (!html) {
      continue;
    }

    pages.push({
      url: link.url,
      html,
      priority: link.priority,
    });
  }

  return pages.sort(
    (a, b) =>
      priorityRank(a.priority) - priorityRank(b.priority) ||
      a.url.localeCompare(b.url)
  );
}
