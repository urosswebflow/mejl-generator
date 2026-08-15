export function stripReplyPrefix(subject: string) {
  const trimmed = subject.trim();

  if (!trimmed) {
    return trimmed;
  }

  return trimmed.replace(/^(re:\s*)+/i, "").trim() || trimmed;
}

export function buildReplySubject(subject: string) {
  const trimmed = subject.trim();

  if (!trimmed) {
    return "Re:";
  }

  if (/^re:/i.test(trimmed)) {
    return trimmed;
  }

  return `Re: ${trimmed}`;
}

export function buildReplyBody(original: {
  from_address: string;
  created_at: string;
  body_text: string | null;
}) {
  const quoteDate = new Date(original.created_at).toLocaleString("sr-RS");
  const quotedText = (original.body_text || "")
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

  return `\n\n\nOn ${quoteDate}, ${original.from_address} wrote:\n${quotedText}`;
}
