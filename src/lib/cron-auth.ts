import { NextRequest } from "next/server";

export function isCronAuthorized(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();

  if (!cronSecret) {
    return false;
  }

  const authHeader = request.headers.get("authorization");

  if (authHeader === `Bearer ${cronSecret}`) {
    return true;
  }

  return request.headers.get("x-cron-secret") === cronSecret;
}
