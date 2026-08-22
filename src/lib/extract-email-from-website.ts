import { extractFromWebsite } from "@/lib/extract-from-website";

export async function extractEmailFromWebsite(
  websiteUrl: string
): Promise<string | null> {
  const result = await extractFromWebsite(websiteUrl);
  return result.email;
}
