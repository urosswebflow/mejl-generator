"use client";

import { useState } from "react";
import { authFetch } from "@/lib/client-auth";
import {
  EMAIL_PROVIDER_OPTIONS,
  getProviderPreset,
} from "@/lib/email-providers";

export type MailAccountPayload = {
  email: string;
  provider: string;
  password: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  imapHost?: string;
  imapPort?: number;
  username?: string;
};

type TestResult = {
  providerLabel: string;
  smtpHost: string;
  imapHost: string;
  smtpOk: boolean;
  imapOk: boolean;
  smtpError: string | null;
  imapError: string | null;
};

type MailAccountFormProps = {
  initialEmail?: string;
  emailLocked?: boolean;
  passwordOptional?: boolean;
  passwordOptionalHint?: string;
  submitLabel: string;
  onSubmit: (payload: MailAccountPayload) => Promise<void>;
  onCancel?: () => void;
};

const inputClass =
  "w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 outline-none focus:border-zinc-500";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Došlo je do greške.";
}

export function MailAccountForm({
  initialEmail = "",
  emailLocked = false,
  passwordOptional = false,
  passwordOptionalHint,
  submitLabel,
  onSubmit,
  onCancel,
}: MailAccountFormProps) {
  const [email, setEmail] = useState(initialEmail);
  const [provider, setProvider] = useState("auto");
  const [password, setPassword] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [smtpSecure, setSmtpSecure] = useState(true);
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [username, setUsername] = useState("");
  const [testing, setTesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [error, setError] = useState("");

  const isCustom = provider === "custom";
  const preset = getProviderPreset(provider);

  function buildPayload(): MailAccountPayload {
    const payload: MailAccountPayload = {
      email: email.trim(),
      provider,
      password,
    };

    if (isCustom) {
      payload.smtpHost = smtpHost.trim();
      payload.smtpPort = Number.parseInt(smtpPort, 10) || 465;
      payload.smtpSecure = smtpSecure;
      payload.imapHost = imapHost.trim();
      payload.imapPort = Number.parseInt(imapPort, 10) || 993;
      payload.username = username.trim() || undefined;
    }

    return payload;
  }

  function resetResult() {
    setTestResult(null);
    setError("");
  }

  async function testConnection() {
    setTesting(true);
    resetResult();

    try {
      const response = await authFetch("/api/email-accounts/test", {
        method: "POST",
        body: JSON.stringify(buildPayload()),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Test veze nije uspeo.");
      }

      setTestResult(data as TestResult);
    } catch (testError) {
      setError(errorMessage(testError));
    } finally {
      setTesting(false);
    }
  }

  async function submit() {
    setSubmitting(true);
    setError("");

    try {
      await onSubmit(buildPayload());
    } catch (submitError) {
      setError(errorMessage(submitError));
    } finally {
      setSubmitting(false);
    }
  }

  const busy = testing || submitting;
  const canTest = Boolean(email.trim() && password.trim());
  const canSubmit = Boolean(email.trim() && (password.trim() || passwordOptional));

  return (
    <div>
      <input
        type="email"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
          resetResult();
        }}
        disabled={emailLocked}
        placeholder="ime@domen.com"
        className={`mt-4 ${inputClass} disabled:opacity-60`}
      />

      <select
        value={provider}
        onChange={(e) => {
          setProvider(e.target.value);
          resetResult();
        }}
        className={`mt-3 ${inputClass}`}
      >
        {EMAIL_PROVIDER_OPTIONS.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>

      {isCustom && (
        <div className="mt-3 grid grid-cols-3 gap-3">
          <input
            value={smtpHost}
            onChange={(e) => setSmtpHost(e.target.value)}
            placeholder="SMTP server (smtp.domen.com)"
            className={`col-span-2 ${inputClass}`}
          />
          <input
            value={smtpPort}
            onChange={(e) => {
              setSmtpPort(e.target.value);
              setSmtpSecure(e.target.value.trim() === "465");
            }}
            placeholder="465"
            inputMode="numeric"
            className={inputClass}
          />
          <input
            value={imapHost}
            onChange={(e) => setImapHost(e.target.value)}
            placeholder="IMAP server (imap.domen.com)"
            className={`col-span-2 ${inputClass}`}
          />
          <input
            value={imapPort}
            onChange={(e) => setImapPort(e.target.value)}
            placeholder="993"
            inputMode="numeric"
            className={inputClass}
          />
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Korisničko ime (ako nije isto kao email)"
            className={`col-span-3 ${inputClass}`}
          />
          <label className="col-span-3 flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={smtpSecure}
              onChange={(e) => setSmtpSecure(e.target.checked)}
            />
            SMTP preko SSL/TLS (port 465). Isključi za STARTTLS (port 587).
          </label>
        </div>
      )}

      <input
        type="password"
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
          resetResult();
        }}
        placeholder={passwordOptional ? "Lozinka / App Password (opciono)" : "Lozinka / App Password"}
        className={`mt-3 ${inputClass}`}
      />

      <p className="mt-2 text-xs text-zinc-500">
        {preset?.passwordHint ||
          (isCustom
            ? "Lozinka naloga kod tvog provajdera."
            : "Gmail traži App Password, a Titan, GoDaddy i većina hostinga običnu lozinku sandučeta.")}
        {passwordOptional && passwordOptionalHint ? ` ${passwordOptionalHint}` : ""}
      </p>

      {testResult && (
        <div className="mt-3 space-y-1 rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-sm">
          <p className="text-zinc-300">
            Provajder: <span className="font-semibold">{testResult.providerLabel}</span>
          </p>
          <p className={testResult.smtpOk ? "text-green-400" : "text-red-400"}>
            {testResult.smtpOk
              ? `✓ SMTP (${testResult.smtpHost}) radi`
              : `✗ ${testResult.smtpError}`}
          </p>
          <p className={testResult.imapOk ? "text-green-400" : "text-red-400"}>
            {testResult.imapOk
              ? `✓ IMAP (${testResult.imapHost}) radi`
              : `✗ ${testResult.imapError}`}
          </p>
        </div>
      )}

      {error && <p className="mt-3 text-sm text-red-400">{error}</p>}

      <div className="mt-6 flex flex-wrap justify-end gap-3">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold disabled:opacity-50"
          >
            Otkaži
          </button>
        )}
        <button
          type="button"
          onClick={() => void testConnection()}
          disabled={busy || !canTest}
          className="rounded-xl bg-zinc-700 px-5 py-3 font-semibold disabled:cursor-not-allowed disabled:opacity-50"
        >
          {testing ? "Testiram..." : "Testiraj vezu"}
        </button>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={busy || !canSubmit}
          className="rounded-xl bg-green-700 px-5 py-3 font-semibold disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? "Čuvanje..." : submitLabel}
        </button>
      </div>
    </div>
  );
}
