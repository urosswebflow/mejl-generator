import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ImapFlow } from "imapflow";
import { buildReplySubject } from "@/lib/email-html";
import {
  applyPlaceholderTemplate,
  getOwnerFirstName,
  resolveTemplateSubject,
  detectTemplateLanguage,
  type PlaceholderValues,
} from "@/lib/generate-proposal";
import {
  isOutreachEligibleLead,
  leadKey,
  normalizeLead,
  type Lead,
} from "@/lib/leads";
import {
  attachOutboundIds,
  insertOutboundMessage,
} from "@/lib/message-store";
import { senderRowToSmtpConfig } from "@/lib/mail-account";
import { normalizeEmailAddress } from "@/lib/messages";
import {
  countsTowardDailyLimit,
  delayHoursForStep,
  eligibleAtAfterDelay,
  getLocalDateKey,
  isWithinSendingWindow,
  minutesSince,
  nextSendingSlot,
  templateIdForStep,
  toSettingsSnapshot,
  type OutreachSettingsSnapshot,
} from "@/lib/outreach-schedule";
import { sendEmail, type SmtpAccountConfig } from "@/lib/send-email";

export type OutreachAccountRow = {
  id: string;
  user_id: string;
  email: string;
  kind: string;
  is_active: boolean;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean;
  smtp_user: string | null;
  smtp_pass_encrypted: string | null;
  imap_host: string | null;
  imap_port: number | null;
  imap_user: string | null;
  imap_pass_encrypted: string | null;
};

export type OutreachEnrollmentRow = {
  id: string;
  user_id: string;
  search_id: string;
  sender_email_id: string;
  recipient_email: string;
  lead_index: number;
  lead_place_id: string | null;
  lead_key: string;
  status: string;
  stop_reason: string | null;
  current_step: number;
  settings_snapshot: OutreachSettingsSnapshot | null;
  eligible_at: string;
  locked_at: string | null;
  lock_token: string | null;
  retry_count: number;
  last_error: string | null;
  email_1_sent_at: string | null;
  email_1_template_id: string | null;
  email_1_rfc_message_id: string | null;
  email_1_subject: string | null;
  email_2_sent_at: string | null;
  email_2_template_id: string | null;
  email_2_rfc_message_id: string | null;
  email_3_sent_at: string | null;
  email_3_template_id: string | null;
  email_3_rfc_message_id: string | null;
  email_3_subject: string | null;
  email_4_sent_at: string | null;
  email_4_template_id: string | null;
  email_4_rfc_message_id: string | null;
  thread_1_rfc_id: string | null;
  thread_1_references: string | null;
  thread_3_rfc_id: string | null;
  thread_3_references: string | null;
};

type SearchHistoryRow = {
  id: string;
  user_id: string;
  title: string;
  profession: string;
  city: string;
  created_at: string;
  leads: Lead[] | null;
  outreach_enabled: boolean;
  mode: string;
  sender_email_id: string | null;
};

type TemplateRow = {
  id: string;
  name: string;
  content_text: string;
  name_only: boolean;
  email_subject: string | null;
};

const LOCK_STALE_MS = 10 * 60 * 1000;
const MAX_SENDS_PER_ACCOUNT = 8;

export { hasValidOwnerName, isOutreachEligibleLead } from "@/lib/leads";

export function accountToSmtpConfig(account: OutreachAccountRow): SmtpAccountConfig {
  const config = senderRowToSmtpConfig(account);

  if (!config) {
    throw new Error(`Outreach nalog ${account.email} nema SMTP podešavanja.`);
  }

  return config;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildReferences(existing: string | null | undefined, messageId: string) {
  return [existing, messageId].filter(Boolean).join(" ").trim();
}

function enrollmentSentAt(enrollment: OutreachEnrollmentRow, step: 1 | 2 | 3 | 4) {
  if (step === 1) return enrollment.email_1_sent_at;
  if (step === 2) return enrollment.email_2_sent_at;
  if (step === 3) return enrollment.email_3_sent_at;
  return enrollment.email_4_sent_at;
}

export async function loadOutreachSettings(
  supabase: SupabaseClient,
  senderEmailId: string
) {
  const { data, error } = await supabase
    .from("outreach_account_settings")
    .select("*")
    .eq("sender_email_id", senderEmailId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (!data) {
    return null;
  }

  return toSettingsSnapshot(data);
}

export async function ensureOutreachSettings(
  supabase: SupabaseClient,
  userId: string,
  senderEmailId: string
) {
  const existing = await supabase
    .from("outreach_account_settings")
    .select("*")
    .eq("sender_email_id", senderEmailId)
    .maybeSingle();

  if (existing.data) {
    return existing.data;
  }

  const { data, error } = await supabase
    .from("outreach_account_settings")
    .insert({
      sender_email_id: senderEmailId,
      user_id: userId,
    })
    .select("*")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data;
}

async function getDailyNewCount(
  supabase: SupabaseClient,
  senderEmailId: string,
  localDate: string
) {
  const { data, error } = await supabase
    .from("outreach_daily_counts")
    .select("new_thread_count")
    .eq("sender_email_id", senderEmailId)
    .eq("local_date", localDate)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data?.new_thread_count || 0;
}

async function incrementDailyNewCount(
  supabase: SupabaseClient,
  senderEmailId: string,
  localDate: string
) {
  const { error } = await supabase.rpc("increment_outreach_daily_count", {
    p_sender_email_id: senderEmailId,
    p_local_date: localDate,
  });

  if (error) {
    throw new Error(error.message);
  }
}

function findLeadForEnrollment(search: SearchHistoryRow, enrollment: OutreachEnrollmentRow) {
  const leads = (search.leads || []).map(normalizeLead);
  const byPlace = enrollment.lead_place_id
    ? leads.find((lead) => lead.placeId === enrollment.lead_place_id)
    : null;

  if (byPlace) {
    return byPlace;
  }

  const byKey = leads.find(
    (lead, index) => leadKey(lead, index) === enrollment.lead_key
  );

  if (byKey) {
    return byKey;
  }

  const byEmail = leads.find(
    (lead) => lead.email.trim().toLowerCase() === enrollment.recipient_email
  );

  if (byEmail) {
    return byEmail;
  }

  return leads[enrollment.lead_index] || null;
}

export async function enrollSearchLeads(
  supabase: SupabaseClient,
  params: {
    userId: string;
    search: SearchHistoryRow;
    senderEmailId: string;
    status: "pending" | "active" | "paused";
  }
) {
  const leads = (params.search.leads || []).map(normalizeLead);
  let enrolled = 0;
  let skipped = 0;

  for (let index = 0; index < leads.length; index += 1) {
    const lead = leads[index];

    if (!isOutreachEligibleLead(lead)) {
      skipped += 1;
      continue;
    }

    const recipientEmail = lead.email.trim().toLowerCase();
    const { error } = await supabase.from("outreach_enrollments").insert({
      user_id: params.userId,
      search_id: params.search.id,
      sender_email_id: params.senderEmailId,
      recipient_email: recipientEmail,
      lead_index: index,
      lead_place_id: lead.placeId || null,
      lead_key: leadKey(lead, index),
      status: params.status,
      current_step: 1,
      eligible_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    if (error) {
      if (error.code === "23505") {
        skipped += 1;
        continue;
      }

      throw new Error(error.message);
    }

    enrolled += 1;
  }

  return { enrolled, skipped };
}

export async function setSearchOutreachEnabled(
  supabase: SupabaseClient,
  params: {
    userId: string;
    searchId: string;
    enabled: boolean;
  }
) {
  const { data: search, error: searchError } = await supabase
    .from("search_history")
    .select("*")
    .eq("id", params.searchId)
    .eq("user_id", params.userId)
    .eq("mode", "outreach")
    .maybeSingle();

  if (searchError || !search) {
    throw new Error("Outreach pretraga nije pronađena.");
  }

  if (!search.sender_email_id) {
    throw new Error("Pretraga nema Outreach email nalog.");
  }

  const { error: updateError } = await supabase
    .from("search_history")
    .update({ outreach_enabled: params.enabled })
    .eq("id", params.searchId)
    .eq("user_id", params.userId);

  if (updateError) {
    throw new Error(updateError.message);
  }

  if (params.enabled) {
    await enrollSearchLeads(supabase, {
      userId: params.userId,
      search: search as SearchHistoryRow,
      senderEmailId: search.sender_email_id,
      status: "active",
    });

    await supabase
      .from("outreach_enrollments")
      .update({
        status: "active",
        stop_reason: null,
        updated_at: new Date().toISOString(),
      })
      .eq("search_id", params.searchId)
      .eq("status", "paused");
  } else {
    await supabase
      .from("outreach_enrollments")
      .update({
        status: "paused",
        updated_at: new Date().toISOString(),
      })
      .eq("search_id", params.searchId)
      .in("status", ["pending", "active"]);
  }

  return { ...search, outreach_enabled: params.enabled };
}

async function loadTemplate(
  supabase: SupabaseClient,
  templateId: string | null
) {
  if (!templateId) {
    return null;
  }

  const { data, error } = await supabase
    .from("proposal_templates")
    .select("id,name,content_text,name_only,email_subject")
    .eq("id", templateId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return (data as TemplateRow | null) || null;
}

async function renderStepEmail(params: {
  template: TemplateRow;
  lead: Lead;
  profession: string;
  step: 1 | 2 | 3 | 4;
  previousSubject?: string | null;
}) {
  if (!params.template.name_only) {
    throw new Error(
      `Šablon „${params.template.name}“ nije Bez AI. Outreach koristi samo placeholder šablone.`
    );
  }

  const values: PlaceholderValues = {
    owner: params.lead.owner,
    companyName: params.lead.name,
    reviews: params.lead.reviews,
    rating: params.lead.rating,
    profession: params.profession,
  };

  const body = applyPlaceholderTemplate(params.template.content_text, values);
  const language = detectTemplateLanguage(params.template.content_text);

  if ((params.step === 2 || params.step === 4) && params.previousSubject) {
    return {
      subject: buildReplySubject(params.previousSubject),
      text: body,
    };
  }

  return {
    subject: resolveTemplateSubject(
      params.template.email_subject || undefined,
      params.lead.name,
      values,
      language
    ),
    text: body,
  };
}

type ClaimQueue = {
  // Enabled outreach searches, oldest first. Searches with no due leads are removed during the run.
  searchIds: string[];
  includeFirstStep: boolean;
};

function dueEnrollmentsQuery(
  supabase: SupabaseClient,
  senderEmailId: string,
  nowIso: string,
  staleBefore: string,
  steps: number[]
) {
  return supabase
    .from("outreach_enrollments")
    .select("*, search_history!inner(id,outreach_enabled,mode)")
    .eq("sender_email_id", senderEmailId)
    .in("status", ["pending", "active"])
    .lte("eligible_at", nowIso)
    .in("current_step", steps)
    .eq("search_history.outreach_enabled", true)
    .eq("search_history.mode", "outreach")
    .or(`locked_at.is.null,locked_at.lt."${staleBefore}"`);
}

async function claimNextEnrollment(
  supabase: SupabaseClient,
  senderEmailId: string,
  nowIso: string,
  queue: ClaimQueue
) {
  const staleBefore = new Date(Date.now() - LOCK_STALE_MS).toISOString();

  const { data: replies, error: repliesError } = await dueEnrollmentsQuery(
    supabase,
    senderEmailId,
    nowIso,
    staleBefore,
    [2, 4]
  )
    .order("eligible_at", { ascending: true })
    .limit(40);

  if (repliesError) {
    throw new Error(repliesError.message);
  }

  const claimedReply = await claimFirstAvailable(
    supabase,
    replies || [],
    nowIso,
    staleBefore
  );

  if (claimedReply) {
    return claimedReply;
  }

  const steps = queue.includeFirstStep ? [1, 3] : [3];
  let index = 0;

  while (index < queue.searchIds.length) {
    const { data: candidates, error } = await dueEnrollmentsQuery(
      supabase,
      senderEmailId,
      nowIso,
      staleBefore,
      steps
    )
      .eq("search_id", queue.searchIds[index])
      .order("lead_index", { ascending: true })
      .limit(40);

    if (error) {
      throw new Error(error.message);
    }

    if (!candidates || candidates.length === 0) {
      queue.searchIds.splice(index, 1);
      continue;
    }

    const claimed = await claimFirstAvailable(
      supabase,
      candidates,
      nowIso,
      staleBefore
    );

    if (claimed) {
      return claimed;
    }

    index += 1;
  }

  return null;
}

async function claimFirstAvailable(
  supabase: SupabaseClient,
  candidates: Array<Pick<OutreachEnrollmentRow, "id" | "status" | "current_step">>,
  nowIso: string,
  staleBefore: string
) {
  const lockToken = randomUUID();

  for (const candidate of candidates) {
    const { data: claimed, error: claimError } = await supabase
      .from("outreach_enrollments")
      .update({
        locked_at: nowIso,
        lock_token: lockToken,
        updated_at: nowIso,
      })
      .eq("id", candidate.id)
      .eq("status", candidate.status)
      .eq("current_step", candidate.current_step)
      .or(`locked_at.is.null,locked_at.lt."${staleBefore}"`)
      .select("*")
      .maybeSingle();

    if (claimError) {
      throw new Error(claimError.message);
    }

    if (claimed) {
      return claimed as OutreachEnrollmentRow;
    }
  }

  return null;
}

async function failEnrollment(
  supabase: SupabaseClient,
  enrollment: OutreachEnrollmentRow,
  message: string,
  settings: OutreachSettingsSnapshot
) {
  const retryCount = (enrollment.retry_count || 0) + 1;
  const retryMinutes = retryCount === 1 ? 5 : retryCount === 2 ? 15 : 45;
  const nextTry = nextSendingSlot(
    new Date(Date.now() + retryMinutes * 60 * 1000),
    settings
  );

  await supabase
    .from("outreach_enrollments")
    .update({
      locked_at: null,
      lock_token: null,
      retry_count: retryCount,
      last_error: message,
      eligible_at: retryCount >= 3 ? enrollment.eligible_at : nextTry.toISOString(),
      status: retryCount >= 3 ? "stopped" : enrollment.status,
      stop_reason: retryCount >= 3 ? "send_failed" : enrollment.stop_reason,
      updated_at: new Date().toISOString(),
    })
    .eq("id", enrollment.id);
}

async function sendClaimedEnrollment(params: {
  supabase: SupabaseClient;
  account: OutreachAccountRow;
  smtp: SmtpAccountConfig;
  liveSettings: OutreachSettingsSnapshot;
  enrollment: OutreachEnrollmentRow;
  lastSentAt: string | null;
}) {
  const { supabase, account, smtp, liveSettings, enrollment } = params;
  const now = new Date();
  const step = enrollment.current_step as 1 | 2 | 3 | 4;

  if (enrollmentSentAt(enrollment, step)) {
    await supabase
      .from("outreach_enrollments")
      .update({
        locked_at: null,
        lock_token: null,
        updated_at: now.toISOString(),
      })
      .eq("id", enrollment.id);

    return { sent: false, reason: "already_sent" };
  }

  const snapshot = enrollment.settings_snapshot || liveSettings;
  const settings = step === 1 ? liveSettings : snapshot;

  if (!account.is_active) {
    await failEnrollment(supabase, enrollment, "Nalog nije aktivan.", settings);
    return { sent: false, reason: "inactive" };
  }

  if (!isWithinSendingWindow(now, liveSettings)) {
    const next = nextSendingSlot(now, liveSettings);
    await supabase
      .from("outreach_enrollments")
      .update({
        locked_at: null,
        lock_token: null,
        eligible_at: next.toISOString(),
        updated_at: now.toISOString(),
      })
      .eq("id", enrollment.id);

    return { sent: false, reason: "outside_window" };
  }

  if (
    minutesSince(params.lastSentAt, now) < liveSettings.delay_between_sends_minutes
  ) {
    await supabase
      .from("outreach_enrollments")
      .update({
        locked_at: null,
        lock_token: null,
        updated_at: now.toISOString(),
      })
      .eq("id", enrollment.id);

    return { sent: false, reason: "min_gap" };
  }

  const localDate = getLocalDateKey(now, liveSettings.timezone);
  const dailyCount = await getDailyNewCount(supabase, account.id, localDate);

  if (
    countsTowardDailyLimit(step) &&
    dailyCount >= liveSettings.daily_new_email_limit
  ) {
    const next = nextSendingSlot(
      new Date(now.getTime() + 60 * 60 * 1000),
      liveSettings
    );
    await supabase
      .from("outreach_enrollments")
      .update({
        locked_at: null,
        lock_token: null,
        eligible_at: next.toISOString(),
        updated_at: now.toISOString(),
      })
      .eq("id", enrollment.id);

    return { sent: false, reason: "daily_limit" };
  }

  const { data: search, error: searchError } = await supabase
    .from("search_history")
    .select("*")
    .eq("id", enrollment.search_id)
    .maybeSingle();

  if (searchError || !search || !search.outreach_enabled) {
    await supabase
      .from("outreach_enrollments")
      .update({
        locked_at: null,
        lock_token: null,
        status: search?.outreach_enabled ? enrollment.status : "paused",
        updated_at: now.toISOString(),
      })
      .eq("id", enrollment.id);

    return { sent: false, reason: "search_off" };
  }

  const lead = findLeadForEnrollment(search as SearchHistoryRow, enrollment);

  if (!lead || !isOutreachEligibleLead(lead)) {
    await supabase
      .from("outreach_enrollments")
      .update({
        locked_at: null,
        lock_token: null,
        status: "skipped",
        stop_reason: "missing_data",
        last_error: "Lead nema ispravan email.",
        updated_at: now.toISOString(),
      })
      .eq("id", enrollment.id);

    return { sent: false, reason: "invalid_lead" };
  }

  const templateId = templateIdForStep(settings, step);
  const template = await loadTemplate(supabase, templateId);

  if (!template) {
    await failEnrollment(
      supabase,
      enrollment,
      `Nedostaje template za Email ${step}.`,
      settings
    );
    return { sent: false, reason: "missing_template" };
  }

  let inReplyToHeader: string | null = null;
  let referencesHeader: string | null = null;
  let previousSubject: string | null = null;

  if (step === 2) {
    inReplyToHeader = enrollment.thread_1_rfc_id;
    referencesHeader = enrollment.thread_1_references || enrollment.thread_1_rfc_id;
    previousSubject = enrollment.email_1_subject;
  }

  if (step === 4) {
    inReplyToHeader = enrollment.thread_3_rfc_id;
    referencesHeader = enrollment.thread_3_references || enrollment.thread_3_rfc_id;
    previousSubject = enrollment.email_3_subject;
  }

  if ((step === 2 && !enrollment.thread_1_rfc_id) || (step === 4 && !enrollment.thread_3_rfc_id)) {
    await failEnrollment(
      supabase,
      enrollment,
      `Nedostaju thread podaci za Email ${step} reply.`,
      settings
    );
    return { sent: false, reason: "missing_thread" };
  }

  const rendered = await renderStepEmail({
    template,
    lead,
    profession: search.profession || "",
    step,
    previousSubject,
  });

  let sendResult: { id: string | null };

  try {
    sendResult = await sendEmail({
      from: account.email,
      to: lead.email.trim().toLowerCase(),
      subject: rendered.subject,
      text: rendered.text,
      account: smtp,
      inReplyToHeader,
      referencesHeader,
    });
  } catch (error) {
    await failEnrollment(
      supabase,
      enrollment,
      error instanceof Error ? error.message : "SMTP slanje nije uspelo.",
      settings
    );
    return { sent: false, reason: "smtp_error" };
  }

  const rfcId = sendResult.id;
  const sentAt = new Date().toISOString();

  if (!rfcId) {
    await failEnrollment(
      supabase,
      enrollment,
      "SMTP nije vratio Message-ID.",
      settings
    );
    return { sent: false, reason: "missing_message_id" };
  }

  const message = await insertOutboundMessage(supabase, {
    userId: enrollment.user_id,
    senderEmailId: account.id,
    from: account.email,
    to: lead.email.trim().toLowerCase(),
    subject: rendered.subject,
    text: rendered.text,
    rfcInReplyTo: inReplyToHeader,
    rfcReferences: referencesHeader,
    rfcMessageId: rfcId,
  });

  await attachOutboundIds(supabase, message.id, {
    rfcMessageId: rfcId,
  });

  const patch: Record<string, unknown> = {
    locked_at: null,
    lock_token: null,
    retry_count: 0,
    last_error: null,
    settings_snapshot: step === 1 ? liveSettings : settings,
    updated_at: sentAt,
    status: "active",
  };

  if (step === 1) {
    patch.email_1_sent_at = sentAt;
    patch.email_1_template_id = template.id;
    patch.email_1_rfc_message_id = rfcId;
    patch.email_1_smtp_id = rfcId;
    patch.email_1_subject = rendered.subject;
    patch.thread_1_rfc_id = rfcId;
    patch.thread_1_references = rfcId;
    patch.current_step = 2;
    patch.eligible_at = eligibleAtAfterDelay(
      new Date(sentAt),
      delayHoursForStep(settings, 2),
      liveSettings
    ).toISOString();
  } else if (step === 2) {
    patch.email_2_sent_at = sentAt;
    patch.email_2_template_id = template.id;
    patch.email_2_rfc_message_id = rfcId;
    patch.email_2_smtp_id = rfcId;
    patch.thread_1_references = buildReferences(enrollment.thread_1_references, rfcId);
    patch.current_step = 3;
    patch.eligible_at = eligibleAtAfterDelay(
      new Date(sentAt),
      delayHoursForStep(settings, 3),
      liveSettings
    ).toISOString();
  } else if (step === 3) {
    patch.email_3_sent_at = sentAt;
    patch.email_3_template_id = template.id;
    patch.email_3_rfc_message_id = rfcId;
    patch.email_3_smtp_id = rfcId;
    patch.email_3_subject = rendered.subject;
    patch.thread_3_rfc_id = rfcId;
    patch.thread_3_references = rfcId;
    patch.current_step = 4;
    patch.eligible_at = eligibleAtAfterDelay(
      new Date(sentAt),
      delayHoursForStep(settings, 4),
      liveSettings
    ).toISOString();
  } else {
    patch.email_4_sent_at = sentAt;
    patch.email_4_template_id = template.id;
    patch.email_4_rfc_message_id = rfcId;
    patch.email_4_smtp_id = rfcId;
    patch.thread_3_references = buildReferences(enrollment.thread_3_references, rfcId);
    patch.current_step = 5;
    patch.status = "completed";
    patch.eligible_at = sentAt;
  }

  const { error: saveError } = await supabase
    .from("outreach_enrollments")
    .update(patch)
    .eq("id", enrollment.id);

  if (saveError) {
    throw new Error(saveError.message);
  }

  if (countsTowardDailyLimit(step)) {
    await incrementDailyNewCount(supabase, account.id, localDate);
  }

  await supabase
    .from("outreach_account_settings")
    .update({
      last_sent_at: sentAt,
      updated_at: sentAt,
    })
    .eq("sender_email_id", account.id);

  return { sent: true, step, rfcId };
}

export async function detectAccountReplies(
  supabase: SupabaseClient,
  account: OutreachAccountRow
) {
  if (!account.imap_host || !account.imap_pass_encrypted) {
    return { stopped: 0 };
  }

  const smtp = accountToSmtpConfig(account);
  const client = new ImapFlow({
    host: smtp.imapHost || "imap.gmail.com",
    port: smtp.imapPort || 993,
    secure: smtp.imapSecure ?? true,
    auth: {
      user: smtp.imapUser || smtp.user,
      pass: smtp.imapPass || smtp.pass,
    },
    logger: false,
  });

  const { data: active } = await supabase
    .from("outreach_enrollments")
    .select("id,recipient_email")
    .eq("sender_email_id", account.id)
    .in("status", ["pending", "active", "paused"])
    .not("email_1_sent_at", "is", null);

  const byEmail = new Map(
    (active || []).map((row) => [normalizeEmailAddress(row.recipient_email), row.id])
  );

  if (byEmail.size === 0) {
    return { stopped: 0 };
  }

  let stopped = 0;

  try {
    await client.connect();
    await client.mailboxOpen("INBOX");
    const since = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const uids = await client.search({ since });

    if (!uids || uids.length === 0) {
      return { stopped: 0 };
    }

    for await (const message of client.fetch(uids, { envelope: true, uid: true })) {
      const fromAddress = normalizeEmailAddress(
        message.envelope?.from?.[0]?.address || ""
      );
      const enrollmentId = byEmail.get(fromAddress);

      if (!fromAddress || !enrollmentId) {
        continue;
      }

      const rfcId = message.envelope?.messageId || `uid-${message.uid}`;

      const { error: insertError } = await supabase
        .from("outreach_reply_events")
        .insert({
          sender_email_id: account.id,
          enrollment_id: enrollmentId,
          rfc_message_id: rfcId,
          from_address: fromAddress,
        });

      if (insertError) {
        if (insertError.code === "23505") {
          continue;
        }

        throw new Error(insertError.message);
      }

      const { error: stopError } = await supabase
        .from("outreach_enrollments")
        .update({
          status: "stopped",
          stop_reason: "reply",
          locked_at: null,
          lock_token: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", enrollmentId)
        .in("status", ["pending", "active", "paused"]);

      if (!stopError) {
        stopped += 1;
      }
    }
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }

  return { stopped };
}

export async function processOutreachAccount(
  supabase: SupabaseClient,
  account: OutreachAccountRow
) {
  const settingsRow = await ensureOutreachSettings(
    supabase,
    account.user_id,
    account.id
  );
  const liveSettings = toSettingsSnapshot(settingsRow);
  const result = {
    account: account.email,
    enrolled: 0,
    sent: 0,
    repliesStopped: 0,
    skipped: 0,
    errors: [] as string[],
  };

  try {
    const replies = await detectAccountReplies(supabase, account);
    result.repliesStopped = replies.stopped;
  } catch (error) {
    result.errors.push(
      `IMAP: ${error instanceof Error ? error.message : "greška"}`
    );
  }

  const { data: searches } = await supabase
    .from("search_history")
    .select("*")
    .eq("sender_email_id", account.id)
    .eq("mode", "outreach")
    .eq("outreach_enabled", true)
    .order("created_at", { ascending: true });

  for (const search of searches || []) {
    const enrolled = await enrollSearchLeads(supabase, {
      userId: account.user_id,
      search: search as SearchHistoryRow,
      senderEmailId: account.id,
      status: "active",
    });
    result.enrolled += enrolled.enrolled;
  }

  if (!account.is_active) {
    return result;
  }

  let lastSentAt = settingsRow.last_sent_at as string | null;
  let smtp: SmtpAccountConfig;

  try {
    smtp = accountToSmtpConfig(account);
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : "SMTP config");
    return result;
  }

  // Not filtered by sender: leads keep the account they were enrolled with even if the search's sender changes.
  const { data: queueSearches, error: queueError } = await supabase
    .from("search_history")
    .select("id")
    .eq("user_id", account.user_id)
    .eq("mode", "outreach")
    .eq("outreach_enabled", true)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });

  if (queueError) {
    result.errors.push(queueError.message);
    return result;
  }

  const queue: ClaimQueue = {
    searchIds: (queueSearches || []).map((search) => search.id as string),
    includeFirstStep: true,
  };

  let firstEmailsSentToday: number;

  try {
    firstEmailsSentToday = await getDailyNewCount(
      supabase,
      account.id,
      getLocalDateKey(new Date(), liveSettings.timezone)
    );
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : "Daily count");
    return result;
  }

  for (let i = 0; i < MAX_SENDS_PER_ACCOUNT; i += 1) {
    if (!isWithinSendingWindow(new Date(), liveSettings)) {
      break;
    }

    if (minutesSince(lastSentAt, new Date()) < liveSettings.delay_between_sends_minutes) {
      break;
    }

    queue.includeFirstStep =
      queue.includeFirstStep &&
      firstEmailsSentToday < liveSettings.daily_new_email_limit;

    const claimed = await claimNextEnrollment(
      supabase,
      account.id,
      new Date().toISOString(),
      queue
    );

    if (!claimed) {
      break;
    }

    try {
      const sent = await sendClaimedEnrollment({
        supabase,
        account,
        smtp,
        liveSettings,
        enrollment: claimed,
        lastSentAt,
      });

      if (sent.sent) {
        result.sent += 1;
        lastSentAt = new Date().toISOString();

        if (sent.step !== undefined && countsTowardDailyLimit(sent.step)) {
          firstEmailsSentToday += 1;
        }
      } else {
        result.skipped += 1;

        if (sent.reason === "daily_limit") {
          queue.includeFirstStep = false;
        } else if (sent.reason === "min_gap" || sent.reason === "outside_window") {
          break;
        }
      }
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Send error");
      await supabase
        .from("outreach_enrollments")
        .update({
          locked_at: null,
          lock_token: null,
          last_error: error instanceof Error ? error.message : "Send error",
          updated_at: new Date().toISOString(),
        })
        .eq("id", claimed.id);
      break;
    }

    await sleep(250);
  }

  return result;
}

export async function processOutreachQueue(
  supabase: SupabaseClient,
  userId?: string
) {
  let query = supabase
    .from("sender_emails")
    .select("*")
    .eq("kind", "outreach")
    .eq("is_active", true);

  if (userId) {
    query = query.eq("user_id", userId);
  }

  const { data: accounts, error } = await query;

  if (error) {
    throw new Error(error.message);
  }

  const summaries = [];

  for (const account of accounts || []) {
    summaries.push(
      await processOutreachAccount(supabase, account as OutreachAccountRow)
    );
  }

  return summaries;
}

export async function sendOutreachStepNow(params: {
  supabase: SupabaseClient;
  userId: string;
  searchId: string;
  leadIndex: number;
}) {
  const { data: search, error: searchError } = await params.supabase
    .from("search_history")
    .select("*")
    .eq("id", params.searchId)
    .eq("user_id", params.userId)
    .eq("mode", "outreach")
    .maybeSingle();

  if (searchError || !search) {
    throw new Error("Outreach pretraga nije pronađena.");
  }

  if (!search.sender_email_id) {
    throw new Error("Pretraga nema Outreach nalog.");
  }

  const leads = (search.leads || []).map(normalizeLead);
  const lead = leads[params.leadIndex];

  if (!lead) {
    throw new Error("Lead nije pronađen.");
  }

  if (!isOutreachEligibleLead(lead)) {
    throw new Error("Lead mora imati ispravan email.");
  }

  await enrollSearchLeads(params.supabase, {
    userId: params.userId,
    search: search as SearchHistoryRow,
    senderEmailId: search.sender_email_id,
    status: search.outreach_enabled ? "active" : "paused",
  });

  const recipientEmail = lead.email.trim().toLowerCase();
  const { data: enrollment, error: enrollmentError } = await params.supabase
    .from("outreach_enrollments")
    .select("*")
    .eq("sender_email_id", search.sender_email_id)
    .eq("recipient_email", recipientEmail)
    .maybeSingle();

  if (enrollmentError || !enrollment) {
    throw new Error(
      "Lead nije u sekvenci. Uključi Cold Outreach ili proveri da li je email već korišćen na ovom nalogu."
    );
  }

  if (enrollment.status === "stopped" || enrollment.status === "completed") {
    throw new Error("Sekvenca za ovog leada je zaustavljena ili završena.");
  }

  const { data: account, error: accountError } = await params.supabase
    .from("sender_emails")
    .select("*")
    .eq("id", search.sender_email_id)
    .eq("user_id", params.userId)
    .maybeSingle();

  if (accountError || !account) {
    throw new Error("Outreach nalog nije pronađen.");
  }

  const settingsRow = await ensureOutreachSettings(
    params.supabase,
    params.userId,
    account.id
  );
  const liveSettings = toSettingsSnapshot(settingsRow);
  const nowIso = new Date().toISOString();
  const staleBefore = new Date(Date.now() - LOCK_STALE_MS).toISOString();
  const lockToken = randomUUID();

  const { data: claimed, error: claimError } = await params.supabase
    .from("outreach_enrollments")
    .update({
      locked_at: nowIso,
      lock_token: lockToken,
      status: "active",
      updated_at: nowIso,
    })
    .eq("id", enrollment.id)
    .or(`locked_at.is.null,locked_at.lt."${staleBefore}"`)
    .select("*")
    .maybeSingle();

  if (claimError || !claimed) {
    throw new Error("Ovaj korak se već šalje. Pokušaj ponovo za par minuta.");
  }

  return sendClaimedEnrollment({
    supabase: params.supabase,
    account: account as OutreachAccountRow,
    smtp: accountToSmtpConfig(account as OutreachAccountRow),
    liveSettings,
    enrollment: { ...claimed, lock_token: lockToken } as OutreachEnrollmentRow,
    lastSentAt: settingsRow.last_sent_at,
  });
}
