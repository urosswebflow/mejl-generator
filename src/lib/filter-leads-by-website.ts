import { fetchPlaceWebsite, passesWebsiteFilter } from "@/lib/place-details";
import type { Lead } from "@/lib/leads";
import type { WebsiteFilter } from "@/lib/search-filters";

const DEFAULT_CONCURRENCY = 12;

export async function filterLeadsByWebsite(
  apiKey: string,
  leads: Lead[],
  websiteFilter: WebsiteFilter,
  limit: number,
  concurrency = DEFAULT_CONCURRENCY
) {
  if (websiteFilter === "any") {
    return leads.slice(0, limit);
  }

  const matched: Lead[] = [];
  let nextIndex = 0;
  let stopped = false;

  async function worker() {
    while (!stopped && nextIndex < leads.length) {
      const index = nextIndex;
      nextIndex += 1;
      const lead = leads[index];

      if (!lead.placeId) {
        continue;
      }

      const { hasWebsite } = await fetchPlaceWebsite(apiKey, lead.placeId);

      if (!passesWebsiteFilter(hasWebsite, websiteFilter)) {
        continue;
      }

      matched.push(lead);

      if (matched.length >= limit) {
        stopped = true;
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, leads.length) }, () => worker())
  );

  return matched.slice(0, limit);
}
