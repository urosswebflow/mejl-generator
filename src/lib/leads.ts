import { getOwnerFirstName } from "@/lib/generate-proposal";
import {
  resolveGoogleMapsUrl,
  resolvePlaceId,
} from "@/lib/google-maps-url";
import type { SentEmails } from "@/lib/sent-emails";

export type OutreachSequenceStatus = {
  email1: string | null;
  email2: string | null;
  email3: string | null;
  email4: string | null;
  status?: string | null;
  stopReason?: string | null;
};

export type Lead = {
  placeId?: string;
  name: string;
  originalName?: string;
  address: string;
  googleMapsUrl: string;
  email: string;
  owner: string;
  reviews?: number;
  rating?: number | null;
  sentEmails?: SentEmails;
  outreachSequence?: OutreachSequenceStatus;
  uploaded?: boolean;
};

export function isUploadedLead(lead: Lead) {
  return lead.uploaded === true;
}

export function leadKey(lead: Lead, index: number) {
  if (isUploadedLead(lead)) {
    const email = lead.email.trim().toLowerCase();
    if (email) {
      return `upload:${email}`;
    }

    return `upload:${(lead.name || "").trim().toLowerCase()}:${index}`;
  }

  return lead.placeId || lead.googleMapsUrl || `${lead.name}-${index}`;
}

export function normalizeLead(lead: Lead): Lead {
  const uploaded = isUploadedLead(lead);
  const placeId = uploaded
    ? ""
    : resolvePlaceId(lead.placeId, lead.googleMapsUrl);
  const googleMapsUrl = uploaded
    ? ""
    : resolveGoogleMapsUrl(
        lead.googleMapsUrl,
        placeId,
        lead.name,
        lead.address
      );
  const originalName = (lead.originalName || lead.name || "").trim();

  return {
    ...lead,
    uploaded,
    placeId,
    googleMapsUrl,
    originalName: originalName || lead.name || "",
    name: lead.name || "",
    owner: lead.owner || "",
    email: lead.email || "",
    address: uploaded ? "" : lead.address || "",
    sentEmails: {
      first: lead.sentEmails?.first || null,
      second: lead.sentEmails?.second || null,
      third: lead.sentEmails?.third || null,
    },
    outreachSequence: {
      email1: lead.outreachSequence?.email1 || null,
      email2: lead.outreachSequence?.email2 || null,
      email3: lead.outreachSequence?.email3 || null,
      email4: lead.outreachSequence?.email4 || null,
      status: lead.outreachSequence?.status || null,
      stopReason: lead.outreachSequence?.stopReason || null,
    },
  };
}

export function isValidRecipientEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function hasValidOwnerName(owner: string) {
  return Boolean(getOwnerFirstName(owner));
}

export function isOutreachEligibleLead(lead: Pick<Lead, "email" | "owner">) {
  return isValidRecipientEmail(lead.email) && hasValidOwnerName(lead.owner);
}
