-- Manual vs Outreach isolation, per-account SMTP, sequence state, daily counters.

ALTER TABLE public.sender_emails
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS smtp_host text,
  ADD COLUMN IF NOT EXISTS smtp_port integer,
  ADD COLUMN IF NOT EXISTS smtp_secure boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS smtp_user text,
  ADD COLUMN IF NOT EXISTS smtp_pass_encrypted text,
  ADD COLUMN IF NOT EXISTS imap_host text,
  ADD COLUMN IF NOT EXISTS imap_port integer,
  ADD COLUMN IF NOT EXISTS imap_user text,
  ADD COLUMN IF NOT EXISTS imap_pass_encrypted text;

ALTER TABLE public.sender_emails
  DROP CONSTRAINT IF EXISTS sender_emails_kind_check;

ALTER TABLE public.sender_emails
  ADD CONSTRAINT sender_emails_kind_check
  CHECK (kind IN ('manual', 'outreach'));

CREATE INDEX IF NOT EXISTS sender_emails_user_kind_idx
  ON public.sender_emails (user_id, kind);

ALTER TABLE public.search_history
  ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS outreach_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.search_history
  DROP CONSTRAINT IF EXISTS search_history_mode_check;

ALTER TABLE public.search_history
  ADD CONSTRAINT search_history_mode_check
  CHECK (mode IN ('manual', 'outreach'));

CREATE INDEX IF NOT EXISTS search_history_user_mode_sender_idx
  ON public.search_history (user_id, mode, sender_email_id, created_at DESC);

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS rfc_message_id text,
  ADD COLUMN IF NOT EXISTS rfc_in_reply_to text,
  ADD COLUMN IF NOT EXISTS rfc_references text;

CREATE INDEX IF NOT EXISTS messages_rfc_message_id_idx
  ON public.messages (rfc_message_id)
  WHERE rfc_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.outreach_account_settings (
  sender_email_id uuid PRIMARY KEY REFERENCES public.sender_emails(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  daily_new_email_limit integer NOT NULL DEFAULT 10,
  timezone text NOT NULL DEFAULT 'Europe/Belgrade',
  send_from time NOT NULL DEFAULT '09:00',
  send_until time NOT NULL DEFAULT '17:00',
  delay_between_sends_minutes integer NOT NULL DEFAULT 15,
  send_weekends boolean NOT NULL DEFAULT false,
  email_1_template_id uuid REFERENCES public.proposal_templates(id) ON DELETE SET NULL,
  email_2_template_id uuid REFERENCES public.proposal_templates(id) ON DELETE SET NULL,
  email_3_template_id uuid REFERENCES public.proposal_templates(id) ON DELETE SET NULL,
  email_4_template_id uuid REFERENCES public.proposal_templates(id) ON DELETE SET NULL,
  email_2_delay_hours integer NOT NULL DEFAULT 48,
  email_3_delay_hours integer NOT NULL DEFAULT 72,
  email_4_delay_hours integer NOT NULL DEFAULT 96,
  last_sent_at timestamptz,
  imap_last_uid bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outreach_daily_limit_positive CHECK (daily_new_email_limit >= 0),
  CONSTRAINT outreach_delay_between_positive CHECK (delay_between_sends_minutes >= 0),
  CONSTRAINT outreach_delay_hours_positive CHECK (
    email_2_delay_hours >= 0
    AND email_3_delay_hours >= 0
    AND email_4_delay_hours >= 0
  )
);

CREATE INDEX IF NOT EXISTS outreach_account_settings_user_idx
  ON public.outreach_account_settings (user_id);

ALTER TABLE public.outreach_account_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage own outreach settings" ON public.outreach_account_settings;

CREATE POLICY "Users manage own outreach settings"
  ON public.outreach_account_settings
  FOR ALL
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.outreach_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  search_id uuid NOT NULL REFERENCES public.search_history(id) ON DELETE CASCADE,
  sender_email_id uuid NOT NULL REFERENCES public.sender_emails(id) ON DELETE CASCADE,
  recipient_email text NOT NULL,
  lead_index integer NOT NULL DEFAULT 0,
  lead_place_id text,
  lead_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  stop_reason text,
  current_step integer NOT NULL DEFAULT 1,
  settings_snapshot jsonb,
  eligible_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  lock_token uuid,
  retry_count integer NOT NULL DEFAULT 0,
  last_error text,
  email_1_sent_at timestamptz,
  email_1_template_id uuid,
  email_1_smtp_id text,
  email_1_rfc_message_id text,
  email_1_subject text,
  email_2_sent_at timestamptz,
  email_2_template_id uuid,
  email_2_smtp_id text,
  email_2_rfc_message_id text,
  email_3_sent_at timestamptz,
  email_3_template_id uuid,
  email_3_smtp_id text,
  email_3_rfc_message_id text,
  email_3_subject text,
  email_4_sent_at timestamptz,
  email_4_template_id uuid,
  email_4_smtp_id text,
  email_4_rfc_message_id text,
  thread_1_rfc_id text,
  thread_1_references text,
  thread_3_rfc_id text,
  thread_3_references text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outreach_enrollments_status_check CHECK (
    status IN ('pending', 'active', 'paused', 'stopped', 'completed', 'skipped')
  ),
  CONSTRAINT outreach_enrollments_step_check CHECK (current_step >= 1 AND current_step <= 5),
  CONSTRAINT outreach_enrollments_account_recipient_unique UNIQUE (sender_email_id, recipient_email)
);

CREATE INDEX IF NOT EXISTS outreach_enrollments_due_idx
  ON public.outreach_enrollments (sender_email_id, status, eligible_at, current_step);

CREATE INDEX IF NOT EXISTS outreach_enrollments_search_idx
  ON public.outreach_enrollments (search_id, lead_index);

CREATE INDEX IF NOT EXISTS outreach_enrollments_user_idx
  ON public.outreach_enrollments (user_id, sender_email_id);

ALTER TABLE public.outreach_enrollments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage own outreach enrollments" ON public.outreach_enrollments;

CREATE POLICY "Users manage own outreach enrollments"
  ON public.outreach_enrollments
  FOR ALL
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.outreach_daily_counts (
  sender_email_id uuid NOT NULL REFERENCES public.sender_emails(id) ON DELETE CASCADE,
  local_date date NOT NULL,
  new_thread_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (sender_email_id, local_date)
);

ALTER TABLE public.outreach_daily_counts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own outreach daily counts" ON public.outreach_daily_counts;

CREATE POLICY "Users read own outreach daily counts"
  ON public.outreach_daily_counts
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.sender_emails se
      WHERE se.id = outreach_daily_counts.sender_email_id
        AND se.user_id = auth.uid()
    )
  );

CREATE TABLE IF NOT EXISTS public.outreach_reply_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_email_id uuid NOT NULL REFERENCES public.sender_emails(id) ON DELETE CASCADE,
  enrollment_id uuid REFERENCES public.outreach_enrollments(id) ON DELETE SET NULL,
  rfc_message_id text NOT NULL,
  from_address text NOT NULL,
  detected_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outreach_reply_events_unique UNIQUE (sender_email_id, rfc_message_id)
);

ALTER TABLE public.outreach_reply_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own outreach replies" ON public.outreach_reply_events;

CREATE POLICY "Users read own outreach replies"
  ON public.outreach_reply_events
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.sender_emails se
      WHERE se.id = outreach_reply_events.sender_email_id
        AND se.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Users write own outreach daily counts" ON public.outreach_daily_counts;

CREATE POLICY "Users write own outreach daily counts"
  ON public.outreach_daily_counts
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.sender_emails se
      WHERE se.id = outreach_daily_counts.sender_email_id
        AND se.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.sender_emails se
      WHERE se.id = outreach_daily_counts.sender_email_id
        AND se.user_id = auth.uid()
    )
  );

CREATE OR REPLACE FUNCTION public.increment_outreach_daily_count(
  p_sender_email_id uuid,
  p_local_date date
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  result integer;
BEGIN
  IF auth.role() <> 'service_role' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.sender_emails
      WHERE id = p_sender_email_id
        AND user_id = auth.uid()
    ) THEN
      RAISE EXCEPTION 'not allowed';
    END IF;
  END IF;

  INSERT INTO public.outreach_daily_counts (sender_email_id, local_date, new_thread_count)
  VALUES (p_sender_email_id, p_local_date, 1)
  ON CONFLICT (sender_email_id, local_date)
  DO UPDATE SET new_thread_count = public.outreach_daily_counts.new_thread_count + 1
  RETURNING new_thread_count INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_outreach_daily_count(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.increment_outreach_daily_count(uuid, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.increment_outreach_daily_count(uuid, date) TO service_role;
