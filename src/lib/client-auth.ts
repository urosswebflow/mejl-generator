import { supabase } from "@/lib/supabase";

export async function getAccessToken() {
  const { data, error } = await supabase.auth.getSession();

  if (error) {
    throw new Error("Niste prijavljeni.");
  }

  let session = data.session;

  if (session?.expires_at && session.expires_at * 1000 <= Date.now() + 30_000) {
    const { data: refreshed, error: refreshError } =
      await supabase.auth.refreshSession();

    if (refreshError || !refreshed.session) {
      throw new Error("Neispravna ili istekla sesija.");
    }

    session = refreshed.session;
  }

  if (!session?.access_token) {
    throw new Error("Niste prijavljeni.");
  }

  return session.access_token;
}

export function authHeaders(token: string, extra?: HeadersInit) {
  const headers = new Headers(extra);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-Supabase-Authorization", `Bearer ${token}`);
  return headers;
}

export async function authFetch(url: string, init?: RequestInit) {
  const token = await getAccessToken();
  const headers = authHeaders(token, init?.headers);

  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return fetch(url, { ...init, headers });
}
