# Mejl Generator

Next.js aplikacija za pretragu firmi (Google Places), praćenje leadova i generisanje email proposal-a (Gemini). Podaci se čuvaju u Supabase.

## Pokretanje

```bash
npm install
npm run dev
```

Otvori [http://localhost:3000](http://localhost:3000).

## Okruženje (`.env.local`)

### Obavezno

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` — za Resend webhook i cron brisanje Trash-a
- `GOOGLE_MAPS_API_KEY`
- `GEMINI_API_KEY`

### Resend (slanje + inbox)

Minimalna konfiguracija:

- `RESEND_API_KEY`
- `RESEND_WEBHOOK_SECRET`
- `RESEND_DOMAINS` — npr. `tvojdomen.com,drugi-domen.com`

Više Resend naloga (JSON niz):

```env
RESEND_ACCOUNTS=[{"id":"account-1","apiKey":"re_...","webhookSecret":"whsec_...","domains":["domen1.com"]},{"id":"account-2","apiKey":"re_...","webhookSecret":"whsec_...","domains":["domen2.com"]}]
```

### Cron

- `CRON_SECRET` — za `/api/cron/purge-trash` i `/api/cron/outreach`
- `EMAIL_ENCRYPTION_KEY` — obavezno za Outreach SMTP lozinke (npr. `openssl rand -hex 32`)

### Email nalozi

Ručni (Podešavanja) i Outreach nalozi podržavaju Gmail/Google Workspace, Titan, GoDaddy, Hostinger, Zoho, Outlook, Yahoo, iCloud i custom SMTP/IMAP. Provajder se prepoznaje po MX zapisu domena, a prijava se proverava pre čuvanja. Ručni nalog bez lozinke koristi `SMTP_*` / `IMAP_*` iz okruženja (samo za adresu iz `SMTP_USER`).

Da bi ista adresa bila i ručni i Outreach nalog, pokreni `supabase/migrations/20261202_sender_emails_unique_per_kind.sql`.

Vercel cron:

- `/api/cron/purge-trash` — 03:00 UTC, briše Trash stariji od 30 dana
- `/api/cron/outreach` — svakih 5 minuta (na Vercel Hobby planu cron može biti samo jednom dnevno; Pro je potreban za 5-min interval)

## Inbox / Resend webhook

Produkcijski webhook URL:

`https://mejlovi.vercel.app/api/resend/webhook`

Eventi:

- `email.received`
- `email.opened`
- `email.clicked`

## Skripte

- `npm run dev` — razvoj
- `npm run build` — produkcijski build
- `npm run lint` — ESLint
