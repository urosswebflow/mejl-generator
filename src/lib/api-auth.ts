import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { User } from "@supabase/supabase-js";
import { NextRequest } from "next/server";

function bearerFromHeader(value: string | null) {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  return trimmed.toLowerCase().startsWith("bearer ")
    ? trimmed.slice(7).trim()
    : trimmed;
}

function getBearerToken(request: NextRequest) {
  const fromCustom =
    bearerFromHeader(request.headers.get("x-supabase-authorization")) ||
    bearerFromHeader(request.headers.get("x-authorization"));

  if (fromCustom) {
    return fromCustom;
  }

  const fromAuthorization = bearerFromHeader(
    request.headers.get("authorization")
  );

  if (fromAuthorization) {
    return fromAuthorization;
  }

  const scHeaders = request.headers.get("x-vercel-sc-headers");

  if (!scHeaders) {
    return null;
  }

  try {
    const parsed = JSON.parse(scHeaders) as Record<string, string>;
    return (
      bearerFromHeader(parsed["X-Supabase-Authorization"]) ||
      bearerFromHeader(parsed["x-supabase-authorization"]) ||
      bearerFromHeader(parsed.Authorization) ||
      bearerFromHeader(parsed.authorization)
    );
  } catch {
    return null;
  }
}

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    return null;
  }

  return createClient(url, anonKey);
}

export function getSupabaseServiceClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    return null;
  }

  return createClient(url, serviceRoleKey);
}

export function getAuthedSupabaseClient(
  request: NextRequest
): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const token = getBearerToken(request);

  if (!url || !anonKey || !token) {
    return null;
  }

  return createClient(url, anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
}

export async function getUserFromRequest(
  request: NextRequest
): Promise<{ user: User | null; error: string | null }> {
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    return { user: null, error: "Supabase nije konfigurisan." };
  }

  const token = getBearerToken(request);

  if (!token) {
    return { user: null, error: "Niste prijavljeni." };
  }

  const { data, error } = await supabase.auth.getUser(token);

  if (error || !data.user) {
    return { user: null, error: "Neispravna ili istekla sesija." };
  }

  return { user: data.user, error: null };
}
