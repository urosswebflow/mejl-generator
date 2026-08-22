export type OutreachSettingsSnapshot = {
  daily_new_email_limit: number;
  timezone: string;
  send_from: string;
  send_until: string;
  delay_between_sends_minutes: number;
  send_weekends: boolean;
  email_1_template_id: string | null;
  email_2_template_id: string | null;
  email_3_template_id: string | null;
  email_4_template_id: string | null;
  email_2_delay_hours: number;
  email_3_delay_hours: number;
  email_4_delay_hours: number;
};

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export const OUTREACH_TIMEZONES = [
  "Europe/Belgrade",
  "Europe/Zagreb",
  "Europe/Sarajevo",
  "Europe/Podgorica",
  "Europe/Skopje",
  "Europe/Berlin",
  "Europe/Vienna",
  "Europe/Paris",
  "Europe/Rome",
  "Europe/London",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "UTC",
] as const;

export const OUTREACH_DELAY_PRESETS = [24, 48, 72, 96, 168] as const;

function parseTimeParts(value: string) {
  const [hoursRaw, minutesRaw] = value.split(":");
  const hours = Number.parseInt(hoursRaw || "0", 10);
  const minutes = Number.parseInt(minutesRaw || "0", 10);

  return {
    hours: Number.isFinite(hours) ? hours : 0,
    minutes: Number.isFinite(minutes) ? minutes : 0,
  };
}

function getZonedParts(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value || "";

  return {
    weekday: read("weekday"),
    year: Number.parseInt(read("year"), 10),
    month: Number.parseInt(read("month"), 10),
    day: Number.parseInt(read("day"), 10),
    hour: Number.parseInt(read("hour"), 10),
    minute: Number.parseInt(read("minute"), 10),
    second: Number.parseInt(read("second"), 10),
  };
}

function getTimeZoneOffsetMs(date: Date, timeZone: string) {
  const parts = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );

  return asUtc - date.getTime();
}

export function zonedLocalToUtc(
  timeZone: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
) {
  const utcGuess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  const offset = getTimeZoneOffsetMs(utcGuess, timeZone);
  const adjusted = new Date(utcGuess.getTime() - offset);
  const offsetAfter = getTimeZoneOffsetMs(adjusted, timeZone);

  if (offsetAfter !== offset) {
    return new Date(utcGuess.getTime() - offsetAfter);
  }

  return adjusted;
}

export function getLocalDateKey(date: Date, timeZone: string) {
  const parts = getZonedParts(date, timeZone);
  const month = String(parts.month).padStart(2, "0");
  const day = String(parts.day).padStart(2, "0");

  return `${parts.year}-${month}-${day}`;
}

function addDays(year: number, month: number, day: number, amount: number) {
  const utc = new Date(Date.UTC(year, month - 1, day + amount));

  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
    weekday: WEEKDAY_SHORT[utc.getUTCDay()],
  };
}

function isWeekend(weekday: string) {
  return weekday === "Sat" || weekday === "Sun";
}

export function isWithinSendingWindow(now: Date, settings: OutreachSettingsSnapshot) {
  const parts = getZonedParts(now, settings.timezone);

  if (!settings.send_weekends && isWeekend(parts.weekday)) {
    return false;
  }

  const from = parseTimeParts(settings.send_from);
  const until = parseTimeParts(settings.send_until);
  const nowMinutes = parts.hour * 60 + parts.minute;
  const fromMinutes = from.hours * 60 + from.minutes;
  const untilMinutes = until.hours * 60 + until.minutes;

  return nowMinutes >= fromMinutes && nowMinutes < untilMinutes;
}

export function nextSendingSlot(from: Date, settings: OutreachSettingsSnapshot) {
  if (isWithinSendingWindow(from, settings)) {
    return from;
  }

  const fromTime = parseTimeParts(settings.send_from);
  let cursorParts = getZonedParts(from, settings.timezone);

  for (let i = 0; i < 14; i += 1) {
    const day = i === 0 ? cursorParts : addDays(cursorParts.year, cursorParts.month, cursorParts.day, i);
    const weekday =
      i === 0 ? cursorParts.weekday : addDays(cursorParts.year, cursorParts.month, cursorParts.day, i).weekday;

    if (!settings.send_weekends && isWeekend(weekday)) {
      continue;
    }

    const slot = zonedLocalToUtc(
      settings.timezone,
      day.year,
      day.month,
      day.day,
      fromTime.hours,
      fromTime.minutes
    );

    if (slot.getTime() >= from.getTime()) {
      return slot;
    }
  }

  return new Date(from.getTime() + 24 * 60 * 60 * 1000);
}

export function eligibleAtAfterDelay(sentAt: Date, delayHours: number, settings: OutreachSettingsSnapshot) {
  const raw = new Date(sentAt.getTime() + delayHours * 60 * 60 * 1000);
  return nextSendingSlot(raw, settings);
}

export function minutesSince(from: Date | string | null | undefined, now: Date) {
  if (!from) {
    return Number.POSITIVE_INFINITY;
  }

  const then = from instanceof Date ? from : new Date(from);

  return (now.getTime() - then.getTime()) / 60000;
}

export function templateIdForStep(settings: OutreachSettingsSnapshot, step: 1 | 2 | 3 | 4) {
  if (step === 1) return settings.email_1_template_id;
  if (step === 2) return settings.email_2_template_id;
  if (step === 3) return settings.email_3_template_id;
  return settings.email_4_template_id;
}

export function delayHoursForStep(settings: OutreachSettingsSnapshot, step: 2 | 3 | 4) {
  if (step === 2) return settings.email_2_delay_hours;
  if (step === 3) return settings.email_3_delay_hours;
  return settings.email_4_delay_hours;
}

export function isNewThreadStep(step: number) {
  return step === 1 || step === 3;
}

export function toSettingsSnapshot(row: {
  daily_new_email_limit: number;
  timezone: string;
  send_from: string;
  send_until: string;
  delay_between_sends_minutes: number;
  send_weekends: boolean;
  email_1_template_id: string | null;
  email_2_template_id: string | null;
  email_3_template_id: string | null;
  email_4_template_id: string | null;
  email_2_delay_hours: number;
  email_3_delay_hours: number;
  email_4_delay_hours: number;
}): OutreachSettingsSnapshot {
  return {
    daily_new_email_limit: row.daily_new_email_limit,
    timezone: row.timezone || "Europe/Belgrade",
    send_from: String(row.send_from).slice(0, 5),
    send_until: String(row.send_until).slice(0, 5),
    delay_between_sends_minutes: row.delay_between_sends_minutes,
    send_weekends: row.send_weekends,
    email_1_template_id: row.email_1_template_id,
    email_2_template_id: row.email_2_template_id,
    email_3_template_id: row.email_3_template_id,
    email_4_template_id: row.email_4_template_id,
    email_2_delay_hours: row.email_2_delay_hours,
    email_3_delay_hours: row.email_3_delay_hours,
    email_4_delay_hours: row.email_4_delay_hours,
  };
}
