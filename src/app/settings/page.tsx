"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  MailAccountForm,
  type MailAccountPayload,
} from "@/components/mail-account-form";
import { authFetch } from "@/lib/client-auth";
import { supabase } from "@/lib/supabase";

type SenderEmail = {
  id: string;
  email: string;
  created_at: string;
  providerLabel?: string;
  canSend?: boolean;
  usesEnvSmtp?: boolean;
};

export default function SettingsPage() {
  const [authLoading, setAuthLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [emails, setEmails] = useState<SenderEmail[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [formKey, setFormKey] = useState(0);
  const [connectTarget, setConnectTarget] = useState<SenderEmail | null>(null);

  async function loadEmails() {
    setListLoading(true);

    try {
      const response = await authFetch("/api/sender-emails");
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri učitavanju mejlova.");
      }

      setEmails(data.emails || []);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Greška pri učitavanju mejlova."
      );
      setEmails([]);
    } finally {
      setListLoading(false);
    }
  }

  useEffect(() => {
    async function init() {
      const { data } = await supabase.auth.getSession();

      if (!data.session) {
        setIsAuthenticated(false);
        setAuthLoading(false);
        setListLoading(false);
        return;
      }

      setIsAuthenticated(true);
      await loadEmails();
      setAuthLoading(false);
    }

    void init();
  }, []);

  async function addEmail(payload: MailAccountPayload) {
    setMessage("");

    const response = await authFetch("/api/sender-emails", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Greška pri dodavanju mejla.");
    }

    setEmails((prev) => [...prev, data.email]);
    setFormKey((key) => key + 1);
    setMessage(data.warning || "Email je uspešno dodat.");
  }

  async function connectEmail(payload: MailAccountPayload) {
    if (!connectTarget) {
      return;
    }

    setMessage("");

    const response = await authFetch("/api/sender-emails", {
      method: "PATCH",
      body: JSON.stringify({ ...payload, id: connectTarget.id }),
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Greška pri povezivanju naloga.");
    }

    setEmails((prev) =>
      prev.map((item) => (item.id === data.email.id ? data.email : item))
    );
    setConnectTarget(null);
    setMessage(data.warning || `${data.email.email} je povezan.`);
  }

  async function removeEmail(id: string) {
    setMessage("");
    setLoading(true);

    try {
      const response = await authFetch("/api/sender-emails", {
        method: "DELETE",
        body: JSON.stringify({ id }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri brisanju mejla.");
      }

      setEmails((prev) => prev.filter((item) => item.id !== id));
      setMessage("Email je uklonjen.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Greška pri brisanju mejla."
      );
    } finally {
      setLoading(false);
    }
  }

  if (authLoading) {
    return (
      <main className="min-h-screen bg-zinc-950 text-white flex items-center justify-center">
        <p>Učitavanje...</p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-white">
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        <div className="mb-8 flex items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold">Mejlovi za slanje</h1>
            <p className="mt-2 text-sm text-zinc-400">
              Dodaj email adrese sa kojih šalješ propozale: Gmail, Google
              Workspace, Titan, GoDaddy, Hostinger, Zoho ili bilo koji SMTP
              nalog.
            </p>
          </div>

          <Link
            href="/"
            className="shrink-0 rounded-xl bg-zinc-800 px-4 py-3 text-sm font-semibold transition hover:bg-zinc-700"
          >
            Nazad
          </Link>
        </div>

        {!isAuthenticated ? (
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-6 text-center">
            <p className="text-zinc-300">Morate biti prijavljeni.</p>
            <Link
              href="/"
              className="mt-4 inline-flex rounded-xl bg-white px-4 py-3 font-semibold text-black"
            >
              Idi na prijavu
            </Link>
          </div>
        ) : (
          <>
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6">
              <h2 className="text-lg font-semibold">Dodaj novi mejl</h2>

              <MailAccountForm
                key={formKey}
                passwordOptional
                passwordOptionalHint="Bez lozinke radi samo glavni nalog iz SMTP_USER podešavanja."
                submitLabel="+ Add new email"
                onSubmit={addEmail}
              />

              {message && (
                <p className="mt-4 text-sm text-zinc-300">{message}</p>
              )}
            </div>

            <div className="mt-6 rounded-2xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6">
              <h2 className="text-lg font-semibold">Lista mejlova</h2>

              {listLoading ? (
                <p className="mt-4 text-sm text-zinc-400">Učitavanje...</p>
              ) : emails.length === 0 ? (
                <p className="mt-4 text-sm text-zinc-400">
                  Još nema dodatih mejlova. Dodaj bar jedan da bi mogao da šalješ
                  propozale.
                </p>
              ) : (
                <ul className="mt-4 space-y-3">
                  {emails.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{item.email}</p>
                        <p
                          className={`text-xs ${
                            item.canSend === false ? "text-amber-400" : "text-zinc-500"
                          }`}
                        >
                          {item.canSend === false
                            ? "Nije povezan, slanje neće raditi"
                            : item.usesEnvSmtp
                              ? "Glavni SMTP nalog (env)"
                              : item.providerLabel}
                        </p>
                      </div>

                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          onClick={() => setConnectTarget(item)}
                          disabled={loading}
                          className="rounded-lg bg-zinc-800 px-3 py-2 text-sm transition hover:bg-zinc-700 disabled:opacity-50"
                        >
                          {item.canSend === false ? "Poveži" : "Promeni nalog"}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeEmail(item.id)}
                          disabled={loading}
                          className="rounded-lg bg-red-950 px-3 py-2 text-sm text-red-300 transition hover:bg-red-900 disabled:opacity-50"
                        >
                          Obriši
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}

        {connectTarget && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Poveži nalog</h3>
              <p className="mt-2 text-sm text-zinc-400">
                Izaberi provajdera i unesi lozinku za {connectTarget.email}.
              </p>
              <MailAccountForm
                initialEmail={connectTarget.email}
                emailLocked
                submitLabel="Sačuvaj"
                onSubmit={connectEmail}
                onCancel={() => setConnectTarget(null)}
              />
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
