"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  setRememberMePreference,
  supabase,
} from "@/lib/supabase";
import type { User } from "@supabase/supabase-js";

function withTimeout<T>(promise: PromiseLike<T>, ms = 10000): Promise<T> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("Request timeout")), ms)
    ),
  ]);
}

function requestErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message === "Request timeout") {
    return "Zahtev je istekao. Pokušajte ponovo.";
  }

  if (error instanceof Error) return error.message;

  return "Došlo je do greške.";
}

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [isLogin, setIsLogin] = useState(true);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [authButtonLoading, setAuthButtonLoading] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [showForgotPassword, setShowForgotPassword] = useState(false);

  useEffect(() => {
    async function refreshSession() {
      try {
        const { data } = await withTimeout(supabase.auth.getSession());
        setUser(data.session?.user ?? null);
      } catch {
        setUser(null);
      } finally {
        setAuthLoading(false);
      }
    }

    const { data: listener } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        setUser(session?.user ?? null);
      }
    );

    void refreshSession();

    return () => {
      listener.subscription.unsubscribe();
    };
  }, []);

  async function handleAuth() {
    try {
      setAuthButtonLoading(true);
      setAuthMessage("");

      if (isLogin) {
        setRememberMePreference(rememberMe);

        const { error } = await withTimeout(
          supabase.auth.signInWithPassword({
            email: authEmail,
            password: authPassword,
          })
        );

        if (error) {
          setAuthMessage(error.message);
          return;
        }
      } else {
        const { error } = await withTimeout(
          supabase.auth.signUp({
            email: authEmail,
            password: authPassword,
          })
        );

        if (error) {
          setAuthMessage(error.message);
          return;
        }

        setAuthMessage(
          "Proverite email i kliknite na verify link za potvrdu naloga."
        );
      }
    } catch (error) {
      setAuthMessage(requestErrorMessage(error));
    } finally {
      setAuthButtonLoading(false);
    }
  }

  async function handleForgotPassword() {
    if (!authEmail.trim()) {
      setAuthMessage("Unesite email adresu.");
      return;
    }

    try {
      setAuthButtonLoading(true);
      setAuthMessage("");

      const { error } = await withTimeout(
        supabase.auth.resetPasswordForEmail(authEmail.trim(), {
          redirectTo: `${window.location.origin}/auth/reset-password`,
        })
      );

      if (error) {
        setAuthMessage(error.message);
        return;
      }

      setAuthMessage(
        "Link za promenu lozinke je poslat na vaš email. Proverite inbox i spam folder."
      );
    } catch (error) {
      setAuthMessage(requestErrorMessage(error));
    } finally {
      setAuthButtonLoading(false);
    }
  }

  async function logout() {
    await supabase.auth.signOut();
    setUser(null);
  }

  if (authLoading) {
    return (
      <main className="min-h-screen bg-zinc-950 text-white flex items-center justify-center">
        <p>Učitavanje...</p>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="min-h-screen bg-[#0f1115] flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-[#1a1d24] border border-[#2a2f3a] rounded-2xl p-8">
          <h1 className="text-3xl font-bold text-white mb-2 text-center">
            Mejl Generator
          </h1>

          <p className="text-gray-400 text-center mb-8">
            {showForgotPassword
              ? "Promena zaboravljene lozinke"
              : isLogin
                ? "Prijava na nalog"
                : "Kreiranje naloga"}
          </p>

          <div className="space-y-4">
            <input
              type="email"
              placeholder="Email"
              value={authEmail}
              onChange={(e) => setAuthEmail(e.target.value)}
              className="w-full bg-[#11141a] border border-[#2a2f3a] rounded-xl px-4 py-3 text-white outline-none"
            />

            {!showForgotPassword && (
              <input
                type="password"
                placeholder="Lozinka"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                className="w-full bg-[#11141a] border border-[#2a2f3a] rounded-xl px-4 py-3 text-white outline-none"
              />
            )}

            {isLogin && !showForgotPassword && (
              <div className="flex items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="h-4 w-4 rounded border-[#2a2f3a] bg-[#11141a] accent-green-600"
                  />
                  Zapamti me
                </label>

                <button
                  type="button"
                  onClick={() => {
                    setShowForgotPassword(true);
                    setAuthMessage("");
                  }}
                  className="text-sm text-gray-400 hover:text-white transition"
                >
                  Zaboravili ste lozinku?
                </button>
              </div>
            )}

            <button
              onClick={showForgotPassword ? handleForgotPassword : handleAuth}
              disabled={authButtonLoading}
              className="w-full bg-green-600 hover:bg-green-700 transition rounded-xl py-3 text-white font-semibold"
            >
              {authButtonLoading
                ? "Molimo sačekajte..."
                : showForgotPassword
                  ? "Pošalji link za promenu"
                  : isLogin
                    ? "Login"
                    : "Register"}
            </button>
          </div>

          {authMessage && (
            <div className="mt-4 text-sm text-center text-gray-300">
              {authMessage}
            </div>
          )}

          {showForgotPassword ? (
            <button
              onClick={() => {
                setShowForgotPassword(false);
                setAuthMessage("");
              }}
              className="mt-6 w-full text-sm text-gray-400 hover:text-white transition"
            >
              Nazad na prijavu
            </button>
          ) : (
            <button
              onClick={() => {
                setIsLogin(!isLogin);
                setAuthMessage("");
              }}
              className="mt-6 w-full text-sm text-gray-400 hover:text-white transition"
            >
              {isLogin
                ? "Nemate nalog? Registrujte se"
                : "Već imate nalog? Login"}
            </button>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-zinc-950 px-4 py-10 text-white sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="mb-10 flex items-start justify-between gap-4">
          <div>
            <h1 className="text-4xl font-bold sm:text-5xl">Mejl Generator</h1>
            <p className="mt-3 max-w-2xl text-zinc-400">
              Izaberi način rada. Ručno slanje i Outreach rade sa Gmail,
              Titan i drugim SMTP nalozima, a svaki režim ima svoju istoriju.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="rounded-xl bg-zinc-800 px-4 py-3 text-sm font-semibold transition hover:bg-zinc-700"
          >
            Logout
          </button>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <Link
            href="/manual"
            className="rounded-3xl border border-zinc-800 bg-zinc-900 p-8 transition hover:border-zinc-600 hover:bg-zinc-900/80"
          >
            <p className="text-sm font-semibold uppercase tracking-wide text-emerald-400">
              Postojeći sistem
            </p>
            <h2 className="mt-3 text-3xl font-bold">Ručno slanje mejlova</h2>
            <p className="mt-4 text-zinc-400">
              Pretraga leadova, istorija, template-i i ručno slanje preko
              office@urosdev.com. Tri checkboxa za praćenje poslatih mejlova.
            </p>
          </Link>

          <Link
            href="/outreach"
            className="rounded-3xl border border-zinc-800 bg-zinc-900 p-8 transition hover:border-zinc-600 hover:bg-zinc-900/80"
          >
            <p className="text-sm font-semibold uppercase tracking-wide text-sky-400">
              Novi sistem
            </p>
            <h2 className="mt-3 text-3xl font-bold">Automatski Outreach</h2>
            <p className="mt-4 text-zinc-400">
              Cold outreach sekvenca od 4 mejla, posebni email nalozi, dnevni
              limit samo za nove threadove i ON/OFF po pretrazi.
            </p>
          </Link>
        </div>
      </div>
    </main>
  );
}
