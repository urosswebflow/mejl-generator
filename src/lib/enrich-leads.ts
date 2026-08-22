import { extractFromWebsite } from "@/lib/extract-from-website";
import { fetchPlaceWebsite } from "@/lib/place-details";
import type { Lead } from "@/lib/leads";

const DEFAULT_CONCURRENCY = 4;

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
) {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker()
  );

  await Promise.all(workers);
  return results;
}

export async function enrichLeadsFromWebsites(
  apiKey: string,
  leads: Lead[],
  concurrency = DEFAULT_CONCURRENCY
) {
  return mapWithConcurrency(leads, concurrency, async (lead) => {
    if (!lead.placeId) {
      return lead;
    }

    const { websiteUrl } = await fetchPlaceWebsite(apiKey, lead.placeId);

    if (!websiteUrl) {
      return lead;
    }

    const extracted = await extractFromWebsite(websiteUrl);

    return {
      ...lead,
      email: extracted.email || lead.email || "",
      owner: extracted.owner || lead.owner || "",
    };
  });
}
