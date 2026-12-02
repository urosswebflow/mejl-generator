-- Allow the same address as both a manual and an outreach sender.

ALTER TABLE public.sender_emails
  DROP CONSTRAINT IF EXISTS sender_emails_user_email_unique;

ALTER TABLE public.sender_emails
  DROP CONSTRAINT IF EXISTS sender_emails_user_email_kind_unique;

ALTER TABLE public.sender_emails
  ADD CONSTRAINT sender_emails_user_email_kind_unique UNIQUE (user_id, email, kind);
