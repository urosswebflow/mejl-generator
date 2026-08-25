"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import Cropper from "react-easy-crop";
import { ChevronDown, Eye, Pencil, Share2, Trash2 } from "lucide-react";
import {
  getRememberMePreference,
  setRememberMePreference,
  supabase,
} from "@/lib/supabase";
import { isValidLeadLimitInput } from "@/lib/limits";
import {
  isOutreachEligibleLead,
  isUploadedLead,
  leadKey,
  normalizeLead,
  type Lead,
} from "@/lib/leads";
import {
  OUTREACH_DELAY_PRESETS,
  OUTREACH_TIMEZONES,
  type OutreachSettingsSnapshot,
} from "@/lib/outreach-schedule";
import { LEAD_UPLOAD_ACCEPT } from "@/lib/lead-upload-constants";
import { PROPOSAL_UPLOAD_ACCEPT } from "@/lib/proposal-upload-constants";
import {
  parseWebsiteFilter,
  type WebsiteFilter,
} from "@/lib/search-filters";
import { markNextSentEmail } from "@/lib/sent-emails";
import type { User } from "@supabase/supabase-js";

type WorkspaceMode = "manual" | "outreach";

type SenderEmail = {
  id: string;
  email: string;
  created_at: string;
};

type SearchHistory = {
  id: string;
  user_id: string;
  title: string;
  profession: string;
  city: string;
  created_at: string;
  leads: Lead[];
  website_filter?: string;
  reviews_min?: number | null;
  reviews_max?: number | null;
  proposal_example_text?: string | null;
  proposal_example_filename?: string | null;
  extract_email?: boolean;
  sender_email_id?: string | null;
  active_template_id?: string | null;
  mode?: WorkspaceMode;
  outreach_enabled?: boolean;
};

type ProposalTemplate = {
  id: string;
  name: string;
  content_text: string;
  original_filename: string | null;
  name_only: boolean;
  email_subject: string | null;
  created_at: string;
  user_id: string;
  creator_email?: string | null;
};

type SharedSearchRow = {
  id: string;
  search_id: string;
  sender_id: string;
  receiver_id: string;
  receiver_email: string;
  created_at: string;
  opened_at: string | null;
};

type ProfileRow = {
  id: string;
  email: string;
  avatar_url: string | null;
};

type SharedNotification = {
  id: string;
  search_id: string;
  sender_id: string;
  sender_email: string;
  sender_avatar_url: string | null;
  title: string;
  profession: string;
  city: string;
  leads: Lead[];
  created_at: string;
  opened_at: string | null;
  website_filter?: string;
  reviews_min?: number | null;
  reviews_max?: number | null;
  proposal_example_text?: string | null;
  proposal_example_filename?: string | null;
  extract_email?: boolean;
  sender_email_id?: string | null;
};

function resolveSearchSenderEmailId(
  senderEmailId: string | null | undefined,
  availableEmails: SenderEmail[]
) {
  if (!senderEmailId) {
    return "";
  }

  return availableEmails.some((item) => item.id === senderEmailId)
    ? senderEmailId
    : "";
}

function fallbackSenderEmailId(
  senderEmailId: string | null | undefined,
  availableEmails: SenderEmail[],
  currentId = ""
) {
  return (
    resolveSearchSenderEmailId(senderEmailId, availableEmails) ||
    resolveSearchSenderEmailId(currentId, availableEmails) ||
    availableEmails[0]?.id ||
    ""
  );
}

function formatOnlyDate(date: string) {
  return new Date(date).toLocaleDateString("sr-RS", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function parseHistoryLeads(value: unknown): Lead[] {
  if (Array.isArray(value)) {
    return value.map(normalizeLead);
  }

  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;

      if (Array.isArray(parsed)) {
        return parsed.map(normalizeLead);
      }
    } catch {
      return [];
    }
  }

  return [];
}

function resolveHistoryLeads(
  record: SearchHistory,
  fallbackItem: SearchHistory,
  currentLeads: Lead[],
  activeId: string | null
) {
  const fromRecord = parseHistoryLeads(record.leads);
  if (fromRecord.length > 0) {
    return fromRecord;
  }

  const fromFallback = parseHistoryLeads(fallbackItem.leads);
  if (fromFallback.length > 0) {
    return fromFallback;
  }

  if (
    currentLeads.length > 0 &&
    activeId &&
    (record.id === activeId || fallbackItem.id === activeId)
  ) {
    return currentLeads;
  }

  return [];
}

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

function formatShortDate(date: string | null) {
  if (!date) return "";

  return new Date(date).toLocaleDateString("sr-RS", {
    day: "2-digit",
    month: "2-digit",
  });
}

function makeTitle(profession: string, city: string) {
  const cleanProfession = profession.trim();
  const cleanCity = city.trim();

  if (!cleanProfession && !cleanCity) return "Nova pretraga";
  if (!cleanCity) return cleanProfession;
  if (!cleanProfession) return cleanCity;

  return `${cleanProfession} - ${cleanCity}`;
}

const EMPTY_OUTREACH_SETTINGS: OutreachSettingsSnapshot = {
  daily_new_email_limit: 10,
  timezone: "Europe/Belgrade",
  send_from: "09:00",
  send_until: "17:00",
  delay_between_sends_minutes: 15,
  send_weekends: false,
  email_1_template_id: null,
  email_2_template_id: null,
  email_3_template_id: null,
  email_4_template_id: null,
  email_2_delay_hours: 48,
  email_3_delay_hours: 72,
  email_4_delay_hours: 96,
};

async function getAccessToken() {
  const { data, error } = await supabase.auth.getSession();

  if (error || !data.session?.access_token) {
    throw new Error("Niste prijavljeni.");
  }

  return data.session.access_token;
}

async function authFetch(url: string, init?: RequestInit) {
  const token = await getAccessToken();
  const headers = new Headers(init?.headers);

  headers.set("Authorization", `Bearer ${token}`);

  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return fetch(url, { ...init, headers });
}

async function authSubmitTemplateForm(options: {
  method: "POST" | "PATCH";
  file?: File | null;
  name: string;
  nameOnly: boolean;
  emailSubject: string;
  id?: string;
}) {
  const token = await getAccessToken();
  const formData = new FormData();

  formData.append("name", options.name);
  formData.append("nameOnly", options.nameOnly ? "true" : "false");
  formData.append("emailSubject", options.emailSubject);

  if (options.method === "PATCH" && options.id) {
    formData.append("id", options.id);
  }

  if (options.file) {
    formData.append("file", options.file);
  }

  return fetch("/api/proposal-templates", {
    method: options.method,
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });
}

async function createImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener("load", () => resolve(image));
    image.addEventListener("error", reject);
    image.setAttribute("crossOrigin", "anonymous");
    image.src = url;
  });
}

async function getCroppedImage(
  imageSrc: string,
  pixelCrop: { x: number; y: number; width: number; height: number }
): Promise<Blob> {
  const image = await createImage(imageSrc);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");

  if (!ctx) {
    throw new Error("Canvas context nije dostupan.");
  }

  canvas.width = 500;
  canvas.height = 500;

  ctx.drawImage(
    image,
    pixelCrop.x,
    pixelCrop.y,
    pixelCrop.width,
    pixelCrop.height,
    0,
    0,
    500,
    500
  );

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Nije moguće napraviti crop sliku."));
        return;
      }

      resolve(blob);
    }, "image/jpeg");
  });
}

export function SearchWorkspace({ mode }: { mode: WorkspaceMode }) {
  const router = useRouter();
  const isOutreach = mode === "outreach";
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [isLogin, setIsLogin] = useState(true);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [authButtonLoading, setAuthButtonLoading] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [showForgotPassword, setShowForgotPassword] = useState(false);

  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(false);

  const [profession, setProfession] = useState("");
  const [city, setCity] = useState("");
  const [country, setCountry] = useState("Srbija");
  const [limit, setLimit] = useState("");
  const [searchError, setSearchError] = useState("");
  const [uploadNotice, setUploadNotice] = useState("");
  const [uploadLoading, setUploadLoading] = useState(false);
  const leadUploadInputRef = useRef<HTMLInputElement | null>(null);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [websiteFilter, setWebsiteFilter] = useState<WebsiteFilter>("any");
  const [reviewsMin, setReviewsMin] = useState("");
  const [reviewsMax, setReviewsMax] = useState("");
  const [proposalExampleText, setProposalExampleText] = useState("");
  const [proposalExampleFilename, setProposalExampleFilename] = useState("");
  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(null);
  const [templates, setTemplates] = useState<ProposalTemplate[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [createTemplateModalOpen, setCreateTemplateModalOpen] = useState(false);
  const [editTemplateModalOpen, setEditTemplateModalOpen] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [editingTemplateFilename, setEditingTemplateFilename] = useState("");
  const [selectTemplateModalOpen, setSelectTemplateModalOpen] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateFile, setTemplateFile] = useState<File | null>(null);
  const [templateNameOnly, setTemplateNameOnly] = useState(false);
  const [templateEmailSubject, setTemplateEmailSubject] = useState("");
  const [previewTemplate, setPreviewTemplate] = useState<ProposalTemplate | null>(
    null
  );
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [templateActionLoading, setTemplateActionLoading] = useState(false);
  const [templateActionError, setTemplateActionError] = useState("");
  const [extractEmail, setExtractEmail] = useState(false);

  const [activeProfession, setActiveProfession] = useState("");
  const [activeCity, setActiveCity] = useState("");
  const [activeProposalExampleText, setActiveProposalExampleText] =
    useState("");
  const [activeNameOnly, setActiveNameOnly] = useState(false);
  const [activeTemplateEmailSubject, setActiveTemplateEmailSubject] =
    useState("");

  const [senderEmails, setSenderEmails] = useState<SenderEmail[]>([]);
  const [selectedSenderEmailId, setSelectedSenderEmailId] = useState("");
  const [lockedSenderEmailId, setLockedSenderEmailId] = useState<string | null>(
    null
  );
  const [senderChangeModalOpen, setSenderChangeModalOpen] = useState(false);
  const [pendingSenderEmailId, setPendingSenderEmailId] = useState("");
  const [senderChangeLoading, setSenderChangeLoading] = useState(false);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [newAccountEmail, setNewAccountEmail] = useState("");
  const [newAccountPassword, setNewAccountPassword] = useState("");
  const [accountActionLoading, setAccountActionLoading] = useState(false);
  const [accountActionError, setAccountActionError] = useState("");
  const [accountDropdownOpen, setAccountDropdownOpen] = useState(false);
  const [accountToDelete, setAccountToDelete] = useState<SenderEmail | null>(
    null
  );
  const [accountDeleteLoading, setAccountDeleteLoading] = useState(false);
  const accountDropdownRef = useRef<HTMLDivElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [outreachSettings, setOutreachSettings] =
    useState<OutreachSettingsSnapshot>(EMPTY_OUTREACH_SETTINGS);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [toggleLoadingId, setToggleLoadingId] = useState<string | null>(null);
  const [runLoading, setRunLoading] = useState(false);
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [sendModalLeadIndex, setSendModalLeadIndex] = useState<number | null>(
    null
  );
  const [sendModalPreview, setSendModalPreview] = useState("");
  const [sendModalSubject, setSendModalSubject] = useState("");
  const [sendModalLoading, setSendModalLoading] = useState(false);
  const [sendModalSending, setSendModalSending] = useState(false);
  const [sendModalEditing, setSendModalEditing] = useState(false);
  const [sendModalError, setSendModalError] = useState("");

  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<SearchHistory[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyItemLoadingId, setHistoryItemLoadingId] = useState<string | null>(
    null
  );
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null);
  const leadsSectionRef = useRef<HTMLDivElement | null>(null);
  const openingHistoryRef = useRef(false);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [selectedHistory, setSelectedHistory] = useState<SearchHistory | null>(
    null
  );
  const [deleteLoading, setDeleteLoading] = useState(false);

  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<SearchHistory | null>(null);
  const [shareEmail, setShareEmail] = useState("");
  const [shareMessage, setShareMessage] = useState("");
  const [shareLoading, setShareLoading] = useState(false);

  const [sharedNotifications, setSharedNotifications] = useState<
    SharedNotification[]
  >([]);
  const [bellOpen, setBellOpen] = useState(false);

  const [profileOpen, setProfileOpen] = useState(false);
  const [oldPassword, setOldPassword] = useState("");
  const [newPasswordOne, setNewPasswordOne] = useState("");
  const [newPasswordTwo, setNewPasswordTwo] = useState("");
  const [profileMessage, setProfileMessage] = useState("");
  const [profileLoading, setProfileLoading] = useState(false);

  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [selectedAvatarImage, setSelectedAvatarImage] = useState<string | null>(
    null
  );
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);

  const profileRef = useRef<HTMLDivElement | null>(null);
  const bellRef = useRef<HTMLDivElement | null>(null);
  const saveLeadsTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const avatarObjectUrlRef = useRef<string | null>(null);

  const avatarUrl = user?.user_metadata?.avatar_url || "";
  const firstLetter = (user?.email?.[0] || "U").toUpperCase();

  const canSearch =
    profession.trim().length > 0 &&
    city.trim().length > 0 &&
    country.trim().length > 0 &&
    isValidLeadLimitInput(limit) &&
    (!isOutreach || Boolean(selectedSenderEmailId));
  const isUploadedLeadView =
    isOutreach && leads.length > 0 && leads.every(isUploadedLead);

  function revokeAvatarObjectUrl() {
    if (avatarObjectUrlRef.current) {
      URL.revokeObjectURL(avatarObjectUrlRef.current);
      avatarObjectUrlRef.current = null;
    }
  }

  const unreadCount = sharedNotifications.filter(
    (item) => !item.opened_at
  ).length;

  useEffect(() => {
    setRememberMe(getRememberMePreference());
  }, []);

  useEffect(() => {
    async function refreshSession() {
      try {
        const { data } = await withTimeout(supabase.auth.getSession());

        if (data.session?.user) {
          setUser(data.session.user);

          if (bellOpen) {
            void loadSharedNotifications(data.session.user.id);
          }
        } else {
          setUser(null);
        }
      } catch (error) {
        console.warn(
          "Greška pri osvežavanju sesije:",
          requestErrorMessage(error)
        );
        setUser(null);
      } finally {
        setAuthLoading(false);
      }
    }

    const { data: listener } = supabase.auth.onAuthStateChange(
      async (_event, session) => {
        setUser(session?.user ?? null);

        if (session?.user) {
          void loadSharedNotifications(session.user.id);
        } else {
          setSharedNotifications([]);
        }
      }
    );

    void refreshSession();

    function onVisible() {
      if (document.visibilityState === "visible") {
        void refreshSession();
      }
    }

    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      listener.subscription.unsubscribe();
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);

      if (saveLeadsTimeoutRef.current) {
        clearTimeout(saveLeadsTimeoutRef.current);
      }

      revokeAvatarObjectUrl();
    };
  }, [bellOpen]);

  useEffect(() => {
    if (!user) {
      setSenderEmails([]);
      setSelectedSenderEmailId("");
      return;
    }

    void loadSenderEmails();
    void loadTemplates();
  }, [user?.id, mode]);

  useEffect(() => {
    if (authLoading) {
      return;
    }

    if (!user) {
      router.replace("/");
    }
  }, [authLoading, user, router]);

  useEffect(() => {
    if (!isOutreach || !selectedSenderEmailId) {
      return;
    }

    void loadOutreachSettings(selectedSenderEmailId);
  }, [isOutreach, selectedSenderEmailId]);

  useEffect(() => {
    if (!isOutreach || !selectedSenderEmailId || !historyOpen) {
      return;
    }

    void fetchHistoryList();
  }, [isOutreach, selectedSenderEmailId, historyOpen]);

  useEffect(() => {
    if (!activeTemplateId) {
      setActiveNameOnly(false);
      setActiveTemplateEmailSubject("");
      return;
    }

    const template = templates.find((item) => item.id === activeTemplateId);
    setActiveNameOnly(Boolean(template?.name_only));
    setActiveTemplateEmailSubject(template?.email_subject || "");
  }, [activeTemplateId, templates]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;

      if (
        profileOpen &&
        profileRef.current &&
        !profileRef.current.contains(target)
      ) {
        setProfileOpen(false);
      }

      if (bellOpen && bellRef.current && !bellRef.current.contains(target)) {
        setBellOpen(false);
      }

      if (
        accountDropdownOpen &&
        accountDropdownRef.current &&
        !accountDropdownRef.current.contains(target)
      ) {
        setAccountDropdownOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [profileOpen, bellOpen, accountDropdownOpen]);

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
    if (saveLeadsTimeoutRef.current) {
      clearTimeout(saveLeadsTimeoutRef.current);
    }

    try {
      await withTimeout(supabase.auth.signOut());
    } catch (error) {
      console.error("Greška pri odjavi:", requestErrorMessage(error));
    } finally {
      setUser(null);
      setLeads([]);
      setHistory([]);
      setSharedNotifications([]);
      setHistoryOpen(false);
      setActiveHistoryId(null);
      setSelectedSenderEmailId("");
      setLockedSenderEmailId(null);
      setProfession("");
      setCity("");
      setCountry("Srbija");
      setLimit("");
      setSearchError("");
      setUploadNotice("");
    }
  }

  async function saveCurrentLeads(updatedLeads: Lead[]) {
    if (!activeHistoryId) return;

    try {
      const { error } = await withTimeout(
        supabase
          .from("search_history")
          .update({ leads: updatedLeads })
          .eq("id", activeHistoryId)
      );

      if (error) {
        console.error("Greška pri čuvanju izmena:", error.message);
      }
    } catch (error) {
      console.error("Greška pri čuvanju izmena:", requestErrorMessage(error));
    }
  }

  function applySearchSenderState(
    senderEmailId: string | null | undefined,
    availableEmails: SenderEmail[] = senderEmails
  ) {
    const resolvedId = fallbackSenderEmailId(
      senderEmailId,
      availableEmails,
      selectedSenderEmailId
    );
    setSelectedSenderEmailId(resolvedId);
    setLockedSenderEmailId(resolvedId || null);
  }

  async function persistSearchSenderEmailId(searchId: string, senderEmailId: string) {
    const { error } = await withTimeout(
      supabase
        .from("search_history")
        .update({ sender_email_id: senderEmailId })
        .eq("id", searchId)
    );

    if (error) {
      throw new Error(error.message);
    }

    setHistory((prev) =>
      prev.map((item) =>
        item.id === searchId ? { ...item, sender_email_id: senderEmailId } : item
      )
    );
  }

  async function applySenderSelection(senderEmailId: string) {
    setSelectedSenderEmailId(senderEmailId);

    if (!activeHistoryId) {
      setLockedSenderEmailId(senderEmailId);
      return;
    }

    await persistSearchSenderEmailId(activeHistoryId, senderEmailId);
    setLockedSenderEmailId(senderEmailId);
  }

  async function persistActiveTemplate(
    searchId: string,
    template: ProposalTemplate | null
  ) {
    const { error } = await withTimeout(
      supabase
        .from("search_history")
        .update({
          active_template_id: template?.id || null,
          proposal_example_text: template?.content_text || null,
          proposal_example_filename:
            template?.original_filename || template?.name || null,
        })
        .eq("id", searchId)
    );

    if (error) {
      throw new Error(error.message);
    }

    setHistory((prev) =>
      prev.map((item) =>
        item.id === searchId
          ? {
              ...item,
              active_template_id: template?.id || null,
              proposal_example_text: template?.content_text || null,
              proposal_example_filename:
                template?.original_filename || template?.name || null,
            }
          : item
      )
    );
  }

  async function loadTemplates() {
    setTemplatesLoading(true);

    try {
      const response = await authFetch("/api/proposal-templates");
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri učitavanju šablona.");
      }

      setTemplates((data.templates || []) as ProposalTemplate[]);
    } catch (error) {
      console.error(
        "Greška pri učitavanju šablona:",
        requestErrorMessage(error)
      );
      setTemplates([]);
    } finally {
      setTemplatesLoading(false);
    }
  }

  async function saveSearchHistory(
    foundLeads: Lead[],
    context: {
      profession: string;
      city: string;
      websiteFilter: WebsiteFilter;
      reviewsMin: string;
      reviewsMax: string;
      proposalExampleText: string;
      proposalExampleFilename: string;
      activeTemplateId: string | null;
      extractEmail: boolean;
      senderEmailId?: string | null;
      title?: string;
    }
  ) {
    if (!user) return null;

    const title = context.title?.trim() || makeTitle(context.profession, context.city);
    const normalizedLeads = foundLeads.map(normalizeLead);
    const parsedReviewsMin = context.reviewsMin.trim()
      ? Number.parseInt(context.reviewsMin.trim(), 10)
      : null;
    const parsedReviewsMax = context.reviewsMax.trim()
      ? Number.parseInt(context.reviewsMax.trim(), 10)
      : null;

    try {
      const { data, error } = await withTimeout(
        supabase
          .from("search_history")
          .insert({
            user_id: user.id,
            title,
            profession: context.profession,
            city: context.city,
            leads: normalizedLeads,
            website_filter: context.websiteFilter,
            reviews_min: Number.isFinite(parsedReviewsMin)
              ? parsedReviewsMin
              : null,
            reviews_max: Number.isFinite(parsedReviewsMax)
              ? parsedReviewsMax
              : null,
            proposal_example_text: context.proposalExampleText || null,
            proposal_example_filename: context.proposalExampleFilename || null,
            active_template_id: context.activeTemplateId,
            extract_email: context.extractEmail,
            sender_email_id: context.senderEmailId || null,
            mode,
            outreach_enabled: false,
          })
          .select("*")
          .single(),
        30000
      );

      if (error) {
        console.error("Greška pri čuvanju istorije:", error.message);
        setSearchError(
          `Pretraga je uspela, ali čuvanje u istoriju nije uspelo: ${error.message}`
        );
        return null;
      }

      const saved = data as SearchHistory;
      setHistory((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
      return saved.id;
    } catch (error) {
      console.error("Greška pri čuvanju istorije:", requestErrorMessage(error));
      setSearchError(
        "Pretraga je uspela, ali čuvanje u istoriju nije uspelo. Pokušajte ponovo."
      );
      return null;
    }
  }

  function applySearchContextFromHistory(item: SearchHistory) {
    setActiveProfession(item.profession);
    setActiveCity(item.city);
    setActiveProposalExampleText(item.proposal_example_text || "");
    setWebsiteFilter(parseWebsiteFilter(item.website_filter));
    setReviewsMin(
      item.reviews_min !== null && item.reviews_min !== undefined
        ? String(item.reviews_min)
        : ""
    );
    setReviewsMax(
      item.reviews_max !== null && item.reviews_max !== undefined
        ? String(item.reviews_max)
        : ""
    );
    setProposalExampleText(item.proposal_example_text || "");
    setProposalExampleFilename(item.proposal_example_filename || "");
    setActiveTemplateId(item.active_template_id || null);
    setExtractEmail(Boolean(item.extract_email));
    setCountry("Srbija");
    setTemplateActionError("");
  }

  function resetTemplateFormFields() {
    setTemplateName("");
    setTemplateFile(null);
    setTemplateNameOnly(false);
    setTemplateEmailSubject("");
    setEditingTemplateId(null);
    setEditingTemplateFilename("");
    setTemplateActionError("");
  }

  function openCreateTemplateModal() {
    resetTemplateFormFields();
    setCreateTemplateModalOpen(true);
  }

  function openEditTemplateModal(template: ProposalTemplate) {
    setEditingTemplateId(template.id);
    setEditingTemplateFilename(template.original_filename || "");
    setTemplateName(template.name);
    setTemplateFile(null);
    setTemplateNameOnly(Boolean(template.name_only));
    setTemplateEmailSubject(template.email_subject || "");
    setTemplateActionError("");
    setEditTemplateModalOpen(true);
  }

  function closeTemplateFormModals() {
    setCreateTemplateModalOpen(false);
    setEditTemplateModalOpen(false);
    resetTemplateFormFields();
  }

  function openSelectTemplateModal() {
    setSelectedTemplateId(activeTemplateId || "");
    setTemplateActionError("");
    setSelectTemplateModalOpen(true);
  }

  async function createTemplate() {
    if (!templateName.trim()) {
      setTemplateActionError("Unesite naziv šablona.");
      return;
    }

    if (!templateFile) {
      setTemplateActionError("Izaberite PDF ili DOCX fajl.");
      return;
    }

    setTemplateActionLoading(true);
    setTemplateActionError("");

    try {
      const response = await authSubmitTemplateForm({
        method: "POST",
        file: templateFile,
        name: templateName.trim(),
        nameOnly: templateNameOnly,
        emailSubject: templateEmailSubject.trim(),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri čuvanju šablona.");
      }

      const template = data.template as ProposalTemplate;
      setTemplates((prev) => [template, ...prev]);
      closeTemplateFormModals();
    } catch (error) {
      setTemplateActionError(requestErrorMessage(error));
    } finally {
      setTemplateActionLoading(false);
    }
  }

  async function updateTemplate() {
    if (!editingTemplateId) {
      return;
    }

    if (!templateName.trim()) {
      setTemplateActionError("Unesite naziv šablona.");
      return;
    }

    setTemplateActionLoading(true);
    setTemplateActionError("");

    try {
      const response = await authSubmitTemplateForm({
        method: "PATCH",
        id: editingTemplateId,
        file: templateFile,
        name: templateName.trim(),
        nameOnly: templateNameOnly,
        emailSubject: templateEmailSubject.trim(),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri ažuriranju šablona.");
      }

      const template = data.template as ProposalTemplate;

      setTemplates((prev) =>
        prev.map((item) => (item.id === template.id ? template : item))
      );

      if (activeTemplateId === template.id) {
        setActiveProposalExampleText(template.content_text);
        setProposalExampleText(template.content_text);
        setProposalExampleFilename(
          template.original_filename || `${template.name}.txt`
        );
        setActiveNameOnly(Boolean(template.name_only));
        setActiveTemplateEmailSubject(template.email_subject || "");
      }

      closeTemplateFormModals();
    } catch (error) {
      setTemplateActionError(requestErrorMessage(error));
    } finally {
      setTemplateActionLoading(false);
    }
  }

  async function applySelectedTemplate() {
    const template = templates.find((item) => item.id === selectedTemplateId);

    if (!template) {
      setTemplateActionError("Izaberite šablon.");
      return;
    }

    setTemplateActionLoading(true);
    setTemplateActionError("");

    try {
      setProposalExampleText(template.content_text);
      setProposalExampleFilename(
        template.original_filename || `${template.name}.txt`
      );
      setActiveProposalExampleText(template.content_text);
      setActiveNameOnly(Boolean(template.name_only));
      setActiveTemplateEmailSubject(template.email_subject || "");
      setActiveTemplateId(template.id);

      if (activeHistoryId) {
        await persistActiveTemplate(activeHistoryId, template);
      }

      setSelectTemplateModalOpen(false);
    } catch (error) {
      setTemplateActionError(requestErrorMessage(error));
    } finally {
      setTemplateActionLoading(false);
    }
  }

  async function deleteTemplate(templateId: string) {
    setTemplateActionLoading(true);
    setTemplateActionError("");

    try {
      const response = await authFetch("/api/proposal-templates", {
        method: "DELETE",
        body: JSON.stringify({ id: templateId }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri brisanju šablona.");
      }

      setTemplates((prev) => prev.filter((item) => item.id !== templateId));

      if (activeTemplateId === templateId) {
        setActiveTemplateId(null);
        setProposalExampleText("");
        setProposalExampleFilename("");
        setActiveProposalExampleText("");
        setActiveTemplateEmailSubject("");

        if (activeHistoryId) {
          await persistActiveTemplate(activeHistoryId, null);
        }
      }

      if (selectedTemplateId === templateId) {
        setSelectedTemplateId("");
      }
    } catch (error) {
      setTemplateActionError(requestErrorMessage(error));
    } finally {
      setTemplateActionLoading(false);
    }
  }

  async function clearActiveTemplate() {
    setProposalExampleText("");
    setProposalExampleFilename("");
    setActiveProposalExampleText("");
    setActiveTemplateId(null);

    if (activeHistoryId) {
      try {
        await persistActiveTemplate(activeHistoryId, null);
      } catch (error) {
        console.error(
          "Greška pri uklanjanju šablona:",
          requestErrorMessage(error)
        );
      }
    }
  }

  async function generateLeads() {
    if (!canSearch) return;

    setLoading(true);
    setHistoryOpen(false);
    setSearchError("");
    setUploadNotice("");

    const searchProfession = profession.trim();
    const searchCity = city.trim();
    const searchCountry = country.trim();
    const searchContext = {
      profession: searchProfession,
      city: searchCity,
      websiteFilter,
      reviewsMin,
      reviewsMax,
      proposalExampleText,
      proposalExampleFilename,
      activeTemplateId,
      extractEmail,
    };

    const senderToKeep = fallbackSenderEmailId(
      selectedSenderEmailId,
      senderEmails
    );

    openingHistoryRef.current = true;

    try {
      const params = new URLSearchParams({
        profession: searchProfession,
        city: searchCity,
        country: searchCountry,
        limit: limit.trim(),
        websiteFilter,
      });

      if (reviewsMin.trim()) {
        params.set("reviewsMin", reviewsMin.trim());
      }

      if (reviewsMax.trim()) {
        params.set("reviewsMax", reviewsMax.trim());
      }

      const response = await authFetch(`/api/places?${params.toString()}`);
      const data = await response.json();

      if (!response.ok) {
        setSearchError(data.error || "Greška pri pretrazi.");
        setLeads([]);
        setActiveHistoryId(null);
        return;
      }

      let foundLeads = (data.leads || []).map(normalizeLead);
      const stats = data.stats as
        | {
            rawCount?: number;
            filteredCount?: number;
            returnedCount?: number;
            websiteFilterDeferred?: boolean;
            websiteFilterApplied?: boolean;
          }
        | undefined;

      if (
        websiteFilter !== "any" &&
        foundLeads.length > 0 &&
        !stats?.websiteFilterApplied
      ) {
        try {
          const filterResponse = await authFetch("/api/filter-places", {
            method: "POST",
            body: JSON.stringify({
              leads: foundLeads,
              websiteFilter,
              limit: Number.parseInt(limit.trim(), 10),
            }),
          });
          const filterData = await filterResponse.json();

          if (!filterResponse.ok) {
            throw new Error(
              filterData.error || "Filter po sajtu nije uspeo."
            );
          }

          foundLeads = (filterData.leads || []).map(normalizeLead);
        } catch (error) {
          console.error(
            "Greška pri filteru po sajtu:",
            requestErrorMessage(error)
          );
          setSearchError(
            "Firme su pronađene, ali provera sajta nije uspela. Pokušajte ponovo."
          );
          setLeads([]);
          setActiveHistoryId(null);
          return;
        }
      }

      if (foundLeads.length === 0) {
        const rawCount = stats?.rawCount ?? 0;
        const filteredCount = stats?.filteredCount ?? 0;

        if (rawCount === 0) {
          setSearchError(
            "Nema pronađenih firmi za zadatu delatnost i lokaciju."
          );
        } else if (filteredCount === 0) {
          setSearchError(
            "Firme su pronađene, ali nijedna ne odgovara filterima lokacije/delatnosti."
          );
        } else {
          setSearchError(
            stats?.websiteFilterDeferred
              ? "Firme su pronađene, ali nijedna nema sajt koji odgovara filteru (ili ne odgovara filteru recenzija)."
              : "Firme su pronađene, ali nijedna ne odgovara filterima (recenzije / sajt)."
          );
        }

        setLeads([]);
        setActiveHistoryId(null);
        return;
      }

      setLeads(foundLeads);
      setActiveProfession(searchProfession);
      setActiveCity(searchCity);
      setActiveProposalExampleText(proposalExampleText);

      if (extractEmail) {
        try {
          const enrichResponse = await authFetch("/api/extract-leads", {
            method: "POST",
            body: JSON.stringify({ leads: foundLeads }),
          });
          const enrichData = await enrichResponse.json();

          if (!enrichResponse.ok) {
            throw new Error(
              enrichData.error || "Ekstrakcija emaila sa sajtova nije uspela."
            );
          }

          foundLeads = (enrichData.leads || []).map(normalizeLead);
          setLeads(foundLeads);
        } catch (error) {
          console.error(
            "Greška pri ekstrakciji sa sajtova:",
            requestErrorMessage(error)
          );
          setSearchError(
            "Firme su pronađene, ali ekstrakcija emaila i vlasnika sa sajtova nije uspela. Leadovi su sačuvani bez emaila."
          );
        }
      }

      const newHistoryId = await saveSearchHistory(foundLeads, {
        ...searchContext,
        senderEmailId: senderToKeep || null,
      });
      setActiveHistoryId(newHistoryId);
      applySearchSenderState(senderToKeep || null);
      setProfession("");
      setCity("");
      setCountry("Srbija");
      setLimit("");
    } catch (error) {
      const message = requestErrorMessage(error);
      setSearchError(message);
      setLeads([]);
      setActiveHistoryId(null);
      console.error("Greška pri pretrazi:", message);
    } finally {
      openingHistoryRef.current = false;
      setLoading(false);
    }
  }

  async function handleUploadLeads(file: File | undefined) {
    if (!isOutreach || !selectedSenderEmailId || uploadLoading || loading) {
      return;
    }

    if (!file) {
      return;
    }

    setUploadLoading(true);
    setHistoryOpen(false);
    setSearchError("");
    setUploadNotice("");
    openingHistoryRef.current = true;

    try {
      const token = await getAccessToken();
      const formData = new FormData();
      formData.append("file", file);

      const response = await fetch("/api/outreach/upload-leads", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Upload leadova nije uspeo.");
      }

      const uploadedLeads = ((data.leads || []) as Lead[]).map(normalizeLead);

      if (uploadedLeads.length === 0) {
        throw new Error("Excel nema leadove za unos.");
      }

      const filename =
        typeof data.filename === "string" && data.filename.trim()
          ? data.filename.trim()
          : file.name;
      const skippedDuplicates =
        typeof data.skippedDuplicates === "number" ? data.skippedDuplicates : 0;

      setLeads(uploadedLeads);
      setActiveProfession("Upload");
      setActiveCity("");
      setFiltersOpen(true);

      const newHistoryId = await saveSearchHistory(uploadedLeads, {
        profession: "Upload",
        city: "",
        title: filename,
        websiteFilter,
        reviewsMin,
        reviewsMax,
        proposalExampleText,
        proposalExampleFilename,
        activeTemplateId,
        extractEmail,
        senderEmailId: selectedSenderEmailId,
      });
      setActiveHistoryId(newHistoryId);
      applySearchSenderState(selectedSenderEmailId);

      const skippedText =
        skippedDuplicates > 0
          ? ` Preskočeno ${skippedDuplicates} duplikata.`
          : "";
      setUploadNotice(`Uvezeno ${uploadedLeads.length} leadova.${skippedText}`);

      requestAnimationFrame(() => {
        leadsSectionRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      });
    } catch (error) {
      const message = requestErrorMessage(error);
      setSearchError(message);
      console.error("Greška pri uploadu leadova:", message);
    } finally {
      openingHistoryRef.current = false;
      setUploadLoading(false);

      if (leadUploadInputRef.current) {
        leadUploadInputRef.current.value = "";
      }
    }
  }

  async function fetchHistoryList() {
    try {
      const { data: userData, error: userError } = await withTimeout(
        supabase.auth.getUser()
      );

      if (userError || !userData.user) {
        setHistory([]);
        return;
      }

      if (isOutreach && !selectedSenderEmailId) {
        setHistory([]);
        return;
      }

      let query = supabase
        .from("search_history")
        .select("*")
        .eq("user_id", userData.user.id)
        .eq("mode", mode)
        .order("created_at", { ascending: false });

      if (isOutreach && selectedSenderEmailId) {
        query = query.eq("sender_email_id", selectedSenderEmailId);
      }

      const { data, error } = await withTimeout(query);

      if (error) {
        console.error("Greška pri učitavanju istorije:", error.message);
        setHistory([]);
      } else {
        setHistory((data || []) as SearchHistory[]);
      }
    } catch {
      setHistory([]);
    }
  }

  async function loadHistory() {
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }

    setHistoryLoading(true);
    setHistoryOpen(true);

    try {
      await fetchHistoryList();
    } finally {
      setHistoryLoading(false);
    }
  }

  function toggleHistory() {
    loadHistory();
  }

  async function loadSharedNotifications(userId: string) {
    try {
      const { data: sharedRows, error: sharedError } = await withTimeout(
        supabase
          .from("shared_searches")
          .select("*")
          .eq("receiver_id", userId)
          .order("created_at", { ascending: false })
      );

      if (sharedError || !sharedRows?.length) {
        setSharedNotifications([]);
        return;
      }

      const rows = sharedRows as SharedSearchRow[];

      const searchIds = rows.map((row) => row.search_id);
      const senderIds = rows.map((row) => row.sender_id);

      const { data: searches } = await withTimeout(
        supabase.from("search_history").select("*").in("id", searchIds)
      );

      const { data: profiles } = await withTimeout(
        supabase
          .from("profiles")
          .select("id,email,avatar_url")
          .in("id", senderIds)
      );

      const searchMap = new Map(
        ((searches || []) as SearchHistory[]).map((item) => [item.id, item])
      );

      const profileMap = new Map(
        ((profiles || []) as ProfileRow[]).map((item) => [item.id, item])
      );

      const notifications = rows
        .map((row) => {
          const search = searchMap.get(row.search_id);

          if (!search) return null;

          return {
            id: row.id,
            search_id: row.search_id,
            sender_id: row.sender_id,
            sender_email:
              profileMap.get(row.sender_id)?.email || "Nepoznat korisnik",
            sender_avatar_url:
              profileMap.get(row.sender_id)?.avatar_url || null,
            title: search.title,
            profession: search.profession,
            city: search.city,
            leads: (search.leads || []).map(normalizeLead),
            created_at: row.created_at,
            opened_at: row.opened_at,
            website_filter: search.website_filter,
            reviews_min: search.reviews_min,
            reviews_max: search.reviews_max,
            proposal_example_text: search.proposal_example_text,
            proposal_example_filename: search.proposal_example_filename,
            extract_email: search.extract_email,
            sender_email_id: search.sender_email_id,
          };
        })
        .filter(Boolean) as SharedNotification[];

      setSharedNotifications(notifications);
    } catch (error) {
      console.warn(
        "Greška pri učitavanju obaveštenja:",
        requestErrorMessage(error)
      );
      setSharedNotifications([]);
    }
  }

  async function openHistoryItem(item: SearchHistory) {
    if (historyItemLoadingId) {
      return;
    }

    openingHistoryRef.current = true;
    setHistoryItemLoadingId(item.id);

    let record = item;

    try {
      const cachedLeads = parseHistoryLeads(item.leads);

      if (cachedLeads.length === 0) {
        const { data, error } = await withTimeout(
          supabase.from("search_history").select("*").eq("id", item.id).single()
        );

        if (!error && data) {
          record = data as SearchHistory;
        }
      }

      const normalizedLeads = resolveHistoryLeads(
        record,
        item,
        leads,
        activeHistoryId
      );

      setActiveHistoryId(record.id);
      applySearchContextFromHistory(record);
      setActiveProfession(record.profession);
      setActiveCity(record.city);
      setFiltersOpen(true);
      setSearchError("");
      setUploadNotice("");

      applySearchSenderState(record.sender_email_id);
      setLeads(normalizedLeads);

      if (isOutreach && normalizedLeads.length > 0) {
        const merged = await mergeOutreachEnrollments(
          record.id,
          normalizedLeads
        );
        setLeads(merged);
      }

      setHistoryOpen(false);

      requestAnimationFrame(() => {
        leadsSectionRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      });
    } catch (error) {
      console.error(
        "Greška pri otvaranju pretrage iz istorije:",
        requestErrorMessage(error)
      );
      setSearchError("Greška pri učitavanju leadova iz istorije.");
    } finally {
      openingHistoryRef.current = false;
      setHistoryItemLoadingId(null);
    }
  }

  async function openSharedItem(item: SharedNotification) {
    setLeads(parseHistoryLeads(item.leads));
    setActiveHistoryId(item.search_id);
    setActiveProfession(item.profession);
    setActiveCity(item.city);
    setActiveProposalExampleText(item.proposal_example_text || "");
    setWebsiteFilter(parseWebsiteFilter(item.website_filter));
    setReviewsMin(
      item.reviews_min !== null && item.reviews_min !== undefined
        ? String(item.reviews_min)
        : ""
    );
    setReviewsMax(
      item.reviews_max !== null && item.reviews_max !== undefined
        ? String(item.reviews_max)
        : ""
    );
    setProposalExampleText(item.proposal_example_text || "");
    setProposalExampleFilename(item.proposal_example_filename || "");
    setActiveTemplateId(null);
    setExtractEmail(Boolean(item.extract_email));
    setCountry("Srbija");
    setTemplateActionError("");
    applySearchSenderState(item.sender_email_id);
    setFiltersOpen(true);
    setHistoryOpen(false);
    setBellOpen(false);

    if (!item.opened_at) {
      const now = new Date().toISOString();

      try {
        await withTimeout(
          supabase
            .from("shared_searches")
            .update({ opened_at: now })
            .eq("id", item.id)
        );

        setSharedNotifications((prev) =>
          prev.map((notification) =>
            notification.id === item.id
              ? { ...notification, opened_at: now }
              : notification
          )
        );
      } catch {
        // Marking notification as opened failed silently.
      }
    }
  }

  function askDeleteHistory(item: SearchHistory) {
    setSelectedHistory(item);
    setDeleteModalOpen(true);
  }

  async function confirmDeleteHistory() {
    if (!selectedHistory) return;

    setDeleteLoading(true);

    try {
      const { error } = await withTimeout(
        supabase
          .from("search_history")
          .delete()
          .eq("id", selectedHistory.id)
      );

      if (!error) {
        setHistory((prev) =>
          prev.filter((item) => item.id !== selectedHistory.id)
        );

        if (activeHistoryId === selectedHistory.id) {
          setActiveHistoryId(null);
          setLeads([]);
          setSelectedSenderEmailId("");
          setLockedSenderEmailId(null);
        }
      }
    } catch (error) {
      console.error("Greška pri brisanju:", requestErrorMessage(error));
    } finally {
      setDeleteLoading(false);
      setDeleteModalOpen(false);
      setSelectedHistory(null);
    }
  }

  function openShareModal(item: SearchHistory) {
    setShareTarget(item);
    setShareEmail("");
    setShareMessage("");
    setShareModalOpen(true);
  }

  async function confirmShare() {
    if (!user || !shareTarget) return;

    const receiverEmail = shareEmail.trim().toLowerCase();

    if (!receiverEmail) {
      setShareMessage("Unesite email korisnika.");
      return;
    }

    setShareLoading(true);
    setShareMessage("");

    try {
      const response = await authFetch("/api/share-search", {
        method: "POST",
        body: JSON.stringify({
          searchId: shareTarget.id,
          receiverEmail,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        setShareMessage(data.error || "Greška pri deljenju.");
        return;
      }

      setShareModalOpen(false);
      setShareTarget(null);
      setShareEmail("");
      setShareMessage("");
    } catch (error) {
      setShareMessage(requestErrorMessage(error));
    } finally {
      setShareLoading(false);
    }
  }

  function queueSaveLeads(updatedLeads: Lead[]) {
    if (saveLeadsTimeoutRef.current) {
      clearTimeout(saveLeadsTimeoutRef.current);
    }

    saveLeadsTimeoutRef.current = setTimeout(() => {
      void saveCurrentLeads(updatedLeads);
    }, 450);
  }

  async function updateLead(
    index: number,
    field: "owner" | "email" | "name",
    value: string
  ) {
    const updated = leads.map((lead, i) => {
      if (i !== index) return lead;

      if (field === "name") {
        return {
          ...lead,
          originalName: lead.originalName || lead.name,
          name: value,
        };
      }

      return { ...lead, [field]: value };
    });

    setLeads(updated);
    queueSaveLeads(updated);
  }

  async function toggleSentEmail(
    index: number,
    field: "first" | "second" | "third"
  ) {
    const updated = leads.map((lead, i) => {
      if (i !== index) return lead;

      const currentSent = lead.sentEmails || {
        first: null,
        second: null,
        third: null,
      };

      return {
        ...lead,
        sentEmails: {
          ...currentSent,
          [field]: currentSent[field] ? null : new Date().toISOString(),
        },
      };
    });

    setLeads(updated);
    queueSaveLeads(updated);
  }

  async function loadSenderEmails() {
    try {
      const response = await authFetch(
        isOutreach ? "/api/outreach/accounts" : "/api/sender-emails"
      );
      const data = await response.json();

      if (!response.ok) {
        console.error("Greška pri učitavanju sender mejlova:", data.error);
        setSenderEmails([]);
        return;
      }

      const loaded = (isOutreach ? data.accounts || [] : data.emails || []) as SenderEmail[];
      setSenderEmails(loaded);
      setSelectedSenderEmailId((current) =>
        fallbackSenderEmailId(current, loaded)
      );
    } catch (error) {
      console.error(
        "Greška pri učitavanju sender mejlova:",
        requestErrorMessage(error)
      );
      setSenderEmails([]);
    }
  }

  async function loadOutreachSettings(senderEmailId: string) {
    setSettingsLoading(true);

    try {
      const response = await authFetch(
        `/api/outreach/settings?senderEmailId=${encodeURIComponent(senderEmailId)}`
      );
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri učitavanju settings.");
      }

      setOutreachSettings(data.settings || EMPTY_OUTREACH_SETTINGS);
    } catch (error) {
      setAccountActionError(requestErrorMessage(error));
    } finally {
      setSettingsLoading(false);
    }
  }

  async function saveOutreachSettings() {
    if (!selectedSenderEmailId) {
      return;
    }

    setSettingsSaving(true);
    setAccountActionError("");

    try {
      const response = await authFetch("/api/outreach/settings", {
        method: "PATCH",
        body: JSON.stringify({
          senderEmailId: selectedSenderEmailId,
          ...outreachSettings,
        }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri čuvanju settings.");
      }

      setOutreachSettings(data.settings || outreachSettings);
      setSettingsOpen(false);
    } catch (error) {
      setAccountActionError(requestErrorMessage(error));
    } finally {
      setSettingsSaving(false);
    }
  }

  async function addOutreachAccount() {
    setAccountActionLoading(true);
    setAccountActionError("");

    try {
      const response = await authFetch("/api/outreach/accounts", {
        method: "POST",
        body: JSON.stringify({
          email: newAccountEmail,
          appPassword: newAccountPassword,
        }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri dodavanju naloga.");
      }

      setSenderEmails((prev) => [...prev, data.account]);
      setSelectedSenderEmailId(data.account.id);
      setNewAccountEmail("");
      setNewAccountPassword("");
      setAddAccountOpen(false);
      setAccountDropdownOpen(false);
    } catch (error) {
      setAccountActionError(requestErrorMessage(error));
    } finally {
      setAccountActionLoading(false);
    }
  }

  async function deleteOutreachAccount() {
    if (!accountToDelete) {
      return;
    }

    setAccountDeleteLoading(true);
    setAccountActionError("");

    try {
      const response = await authFetch("/api/outreach/accounts", {
        method: "DELETE",
        body: JSON.stringify({ id: accountToDelete.id }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri brisanju naloga.");
      }

      const remaining = senderEmails.filter(
        (item) => item.id !== accountToDelete.id
      );
      setSenderEmails(remaining);

      if (selectedSenderEmailId === accountToDelete.id) {
        const nextId = remaining[0]?.id || "";

        if (nextId) {
          handleOutreachAccountChange(nextId);
        } else {
          setSelectedSenderEmailId("");
          setLockedSenderEmailId(null);
          setLeads([]);
          setActiveHistoryId(null);
          setHistoryOpen(false);
        }
      }

      setAccountToDelete(null);
    } catch (error) {
      setAccountActionError(requestErrorMessage(error));
    } finally {
      setAccountDeleteLoading(false);
    }
  }

  async function toggleOutreachSearch(item: SearchHistory, enabled: boolean) {
    setToggleLoadingId(item.id);

    try {
      const response = await authFetch("/api/outreach/toggle", {
        method: "POST",
        body: JSON.stringify({ searchId: item.id, enabled }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Toggle nije uspeo.");
      }

      setHistory((prev) =>
        prev.map((row) =>
          row.id === item.id ? { ...row, outreach_enabled: enabled } : row
        )
      );
    } catch (error) {
      setSearchError(requestErrorMessage(error));
    } finally {
      setToggleLoadingId(null);
    }
  }

  async function mergeOutreachEnrollments(searchId: string, currentLeads: Lead[]) {
    try {
      const response = await authFetch(
        `/api/outreach/enrollments?searchId=${encodeURIComponent(searchId)}`
      );
      const data = await response.json();

      if (!response.ok) {
        return currentLeads;
      }

      const enrollments = (data.enrollments || []) as {
        lead_index: number;
        lead_place_id: string | null;
        recipient_email: string;
        status: string;
        stop_reason: string | null;
        email_1_sent_at: string | null;
        email_2_sent_at: string | null;
        email_3_sent_at: string | null;
        email_4_sent_at: string | null;
      }[];

      return currentLeads.map((lead, index) => {
        const match =
          enrollments.find(
            (row) =>
              (lead.placeId && row.lead_place_id === lead.placeId) ||
              row.recipient_email === lead.email.trim().toLowerCase() ||
              row.lead_index === index
          ) || null;

        if (!match) {
          return lead;
        }

        return {
          ...lead,
          outreachSequence: {
            email1: match.email_1_sent_at,
            email2: match.email_2_sent_at,
            email3: match.email_3_sent_at,
            email4: match.email_4_sent_at,
            status: match.status,
            stopReason: match.stop_reason,
          },
        };
      });
    } catch {
      return currentLeads;
    }
  }

  function handleOutreachAccountChange(nextSenderId: string) {
    if (openingHistoryRef.current || nextSenderId === selectedSenderEmailId) {
      return;
    }

    setSelectedSenderEmailId(nextSenderId);
    setLockedSenderEmailId(nextSenderId);
    setLeads([]);
    setActiveHistoryId(null);
    setHistoryOpen(false);
  }

  function handleSenderChange(nextSenderId: string) {
    if (nextSenderId === selectedSenderEmailId) {
      return;
    }

    if (lockedSenderEmailId && nextSenderId !== lockedSenderEmailId) {
      setPendingSenderEmailId(nextSenderId);
      setSenderChangeModalOpen(true);
      return;
    }

    void applySenderSelection(nextSenderId).catch((error) => {
      console.error("Greška pri čuvanju sender mejla:", requestErrorMessage(error));
    });
  }

  async function confirmSenderChange() {
    if (!pendingSenderEmailId) {
      return;
    }

    setSenderChangeLoading(true);

    try {
      await applySenderSelection(pendingSenderEmailId);
      setSenderChangeModalOpen(false);
      setPendingSenderEmailId("");
    } catch (error) {
      console.error("Greška pri promeni sender mejla:", requestErrorMessage(error));
    } finally {
      setSenderChangeLoading(false);
    }
  }

  function cancelSenderChange() {
    setSenderChangeModalOpen(false);
    setPendingSenderEmailId("");
  }

  function isValidRecipientEmail(email: string) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  }

  function canSendToLead(lead: Lead) {
    return (
      senderEmails.length > 0 &&
      Boolean(selectedSenderEmailId) &&
      isValidRecipientEmail(lead.email) &&
      (!isOutreach || Boolean(activeHistoryId))
    );
  }

  function closeSendModal() {
    setSendModalOpen(false);
    setSendModalLeadIndex(null);
    setSendModalPreview("");
    setSendModalSubject("");
    setSendModalError("");
    setSendModalLoading(false);
    setSendModalSending(false);
    setSendModalEditing(false);
  }

  async function openSendModal(lead: Lead, index: number) {
    if (!canSendToLead(lead)) {
      return;
    }

    setSendModalOpen(true);
    setSendModalLeadIndex(index);
    setSendModalPreview("");
    setSendModalSubject("");
    setSendModalError("");
    setSendModalSending(false);
    setSendModalEditing(false);

    if (isOutreach) {
      setSendModalLoading(false);
      setSendModalPreview(
        "Sledeći korak Outreach sekvence biće poslat sa izabranog naloga, uz sve limite, delay i thread pravila."
      );
      setSendModalSubject("Outreach sequence step");
      return;
    }

    setSendModalLoading(true);

    try {
      const response = await authFetch("/api/generate-proposal", {
        method: "POST",
        body: JSON.stringify({
          companyName: lead.name,
          profession: activeProfession,
          city: activeCity,
          address: lead.address,
          owner: lead.owner,
          email: lead.email,
          reviews: lead.reviews ?? 0,
          rating: lead.rating ?? null,
          proposalExampleText: activeProposalExampleText,
          templateSubject: activeTemplateEmailSubject,
          nameOnly: activeNameOnly,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri generisanju preview-a.");
      }

      setSendModalPreview(data.proposal || "");
      setSendModalSubject(
        data.subject || `Predlog saradnje — ${lead.name.trim() || "Vaš biznis"}`
      );
    } catch (error) {
      setSendModalError(requestErrorMessage(error));
    } finally {
      setSendModalLoading(false);
    }
  }

  async function confirmSendEmail() {
    if (sendModalLeadIndex === null) {
      return;
    }

    const lead = leads[sendModalLeadIndex];

    if (!lead || !canSendToLead(lead)) {
      return;
    }

    if (isOutreach) {
      if (!activeHistoryId) {
        setSendModalError("Sačuvaj pretragu pre slanja.");
        return;
      }

      setSendModalSending(true);
      setSendModalError("");

      try {
        const response = await authFetch("/api/outreach/send", {
          method: "POST",
          body: JSON.stringify({
            searchId: activeHistoryId,
            leadIndex: sendModalLeadIndex,
          }),
        });
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "Greška pri slanju mejla.");
        }

        const merged = await mergeOutreachEnrollments(activeHistoryId, leads);
        setLeads(merged);
        closeSendModal();
      } catch (error) {
        setSendModalError(requestErrorMessage(error));
      } finally {
        setSendModalSending(false);
      }

      return;
    }

    if (!sendModalPreview.trim() || !sendModalSubject.trim()) {
      return;
    }

    setSendModalSending(true);
    setSendModalError("");

    try {
      const isFollowUp = Boolean(lead.sentEmails?.first);

      const response = await authFetch("/api/send-proposal-email", {
        method: "POST",
        body: JSON.stringify({
          senderEmailId: selectedSenderEmailId,
          recipientEmail: lead.email.trim(),
          companyName: lead.name,
          profession: activeProfession,
          city: activeCity,
          address: lead.address,
          owner: lead.owner,
          proposalExampleText: activeProposalExampleText,
          templateSubject: activeTemplateEmailSubject,
          nameOnly: activeNameOnly,
          proposalText: sendModalPreview,
          subject: sendModalSubject,
          replyToLatest: isFollowUp,
          reviews: lead.reviews ?? 0,
          rating: lead.rating ?? null,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Greška pri slanju mejla.");
      }

      const updated = leads.map((item, index) =>
        index === sendModalLeadIndex
          ? {
              ...item,
              sentEmails: markNextSentEmail(item.sentEmails),
            }
          : item
      );

      setLeads(updated);
      queueSaveLeads(updated);
      closeSendModal();
    } catch (error) {
      setSendModalError(requestErrorMessage(error));
    } finally {
      setSendModalSending(false);
    }
  }

  function handleAvatarFile(file: File) {
    setProfileMessage("");
    revokeAvatarObjectUrl();

    const imageUrl = URL.createObjectURL(file);
    avatarObjectUrlRef.current = imageUrl;
    setSelectedAvatarImage(imageUrl);
    setCrop({ x: 0, y: 0 });
    setZoom(1);
    setCropModalOpen(true);
  }

  async function saveCroppedAvatar() {
    if (!user || !selectedAvatarImage || !croppedAreaPixels) return;

    setProfileLoading(true);
    setProfileMessage("");

    try {
      const croppedBlob = await getCroppedImage(
        selectedAvatarImage,
        croppedAreaPixels
      );

      const filePath = `${user.id}/avatar-${Date.now()}.jpg`;

      const { error: uploadError } = await withTimeout(
        supabase.storage.from("avatars").upload(filePath, croppedBlob, {
          contentType: "image/jpeg",
          upsert: true,
        })
      );

      if (uploadError) {
        setProfileMessage(uploadError.message);
        return;
      }

      const { data } = supabase.storage.from("avatars").getPublicUrl(filePath);

      const { error: profileError } = await withTimeout(
        supabase
          .from("profiles")
          .update({ avatar_url: data.publicUrl })
          .eq("id", user.id)
      );

      if (profileError) {
        setProfileMessage(profileError.message);
        return;
      }

      const { data: updatedUser, error: updateError } = await withTimeout(
        supabase.auth.updateUser({
          data: {
            avatar_url: data.publicUrl,
          },
        })
      );

      if (updateError) {
        setProfileMessage(updateError.message);
        return;
      }

      if (updatedUser.user) {
        setUser(updatedUser.user);
      }

      setProfileMessage("Slika je uspešno promenjena.");
      setCropModalOpen(false);
      revokeAvatarObjectUrl();
      setSelectedAvatarImage(null);
    } catch (error) {
      setProfileMessage(requestErrorMessage(error));
    } finally {
      setProfileLoading(false);
    }
  }

  async function changePassword() {
    if (!user?.email) return;

    if (!oldPassword || !newPasswordOne || !newPasswordTwo) {
      setProfileMessage("Popunite sva polja za promenu lozinke.");
      return;
    }

    if (newPasswordOne !== newPasswordTwo) {
      setProfileMessage("Nove lozinke se ne poklapaju.");
      return;
    }

    setProfileLoading(true);
    setProfileMessage("");

    try {
      const { error: loginError } = await withTimeout(
        supabase.auth.signInWithPassword({
          email: user.email,
          password: oldPassword,
        })
      );

      if (loginError) {
        setProfileMessage("Stara lozinka nije tačna.");
        return;
      }

      const { error } = await withTimeout(
        supabase.auth.updateUser({
          password: newPasswordOne,
        })
      );

      if (error) {
        setProfileMessage(error.message);
      } else {
        setProfileMessage("Lozinka je uspešno promenjena.");
        setOldPassword("");
        setNewPasswordOne("");
        setNewPasswordTwo("");
      }
    } catch (error) {
      setProfileMessage(requestErrorMessage(error));
    } finally {
      setProfileLoading(false);
    }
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
      <main className="min-h-screen bg-zinc-950 text-white flex items-center justify-center">
        <p>Preusmeravanje na prijavu...</p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-white px-4 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-6 flex flex-col gap-4 sm:mb-10 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
          <div className="min-w-0">
            <Link
              href="/"
              className="text-sm font-semibold text-zinc-400 transition hover:text-white"
            >
              ← Početna
            </Link>
            <h1 className="mt-2 text-3xl font-bold sm:text-5xl">
              {isOutreach ? "Outreach" : "Ručno slanje mejlova"}
            </h1>

            <p className="mt-2 text-sm text-zinc-400 sm:mt-3 sm:text-base">
              {isOutreach
                ? "Automatski cold outreach po email nalogu, odvojeno od ručnog slanja."
                : "Unesi delatnost, grad, državu i broj rezultata."}
            </p>
          </div>

          <div className="flex shrink-0 items-center justify-end gap-3 sm:gap-4">
            <div ref={bellRef} className="relative">
              <button
                onClick={() => {
                  setBellOpen(!bellOpen);

                  if (user) {
                    void loadSharedNotifications(user.id);
                  }
                }}
                className="relative flex h-12 w-12 items-center justify-center rounded-full bg-zinc-800 text-xl transition hover:bg-zinc-700"
              >
                🔔

                {unreadCount > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold text-white">
                    {unreadCount}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 top-14 z-40 w-[min(100vw-2rem,420px)] rounded-2xl border border-zinc-800 bg-zinc-900 p-4 shadow-xl">
                  <h3 className="mb-3 text-lg font-bold">Podeljeno sa mnom</h3>

                  {sharedNotifications.length === 0 ? (
                    <p className="text-sm text-zinc-400">
                      Nema podeljenih pretraga.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {sharedNotifications.map((item) => {
                        const senderLetter = (
                          item.sender_email?.[0] || "?"
                        ).toUpperCase();

                        return (
                          <button
                            key={item.id}
                            onClick={() => openSharedItem(item)}
                            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-left transition hover:bg-zinc-800"
                          >
                            <div className="flex gap-3">
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-green-700 font-bold text-white">
                                {item.sender_avatar_url ? (
                                  <img
                                    src={item.sender_avatar_url}
                                    alt={item.sender_email}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  senderLetter
                                )}
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="text-sm text-zinc-400">
                                  {item.sender_email}
                                </div>

                                <div className="mt-1 font-semibold text-white">
                                  {item.title}
                                </div>

                                <div className="mt-1 text-xs text-zinc-500">
                                  Poslato: {formatOnlyDate(item.created_at)}
                                </div>
                              </div>

                              {!item.opened_at && (
                                <div className="mt-1 h-2 w-2 rounded-full bg-red-500" />
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div ref={profileRef} className="relative">
              <button
                onClick={() => setProfileOpen(!profileOpen)}
                className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-full bg-green-700 text-xl font-bold text-white transition hover:bg-green-600"
              >
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt="Avatar"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  firstLetter
                )}
              </button>

              {profileOpen && (
                <div className="absolute right-0 top-14 z-40 w-[min(100vw-2rem,24rem)] rounded-2xl border border-zinc-800 bg-zinc-900 p-4 shadow-xl sm:w-96 sm:p-6">
                  <div className="flex flex-col items-center">
                    <div className="flex h-24 w-24 items-center justify-center overflow-hidden rounded-full bg-green-700 text-4xl font-bold text-white">
                      {avatarUrl ? (
                        <img
                          src={avatarUrl}
                          alt="Avatar"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        firstLetter
                      )}
                    </div>

                    <p className="mt-4 text-sm text-zinc-300">{user.email}</p>

                    <Link
                      href="/inbox"
                      onClick={() => setProfileOpen(false)}
                      className="mt-4 inline-flex rounded-xl bg-zinc-800 px-4 py-2 text-sm font-semibold transition hover:bg-zinc-700"
                    >
                      Inbox
                    </Link>

                    <Link
                      href="/settings"
                      onClick={() => setProfileOpen(false)}
                      className="mt-3 inline-flex rounded-xl bg-zinc-800 px-4 py-2 text-sm font-semibold transition hover:bg-zinc-700"
                    >
                      Mejlovi za slanje
                    </Link>

                    <label className="mt-4 cursor-pointer rounded-xl bg-zinc-800 px-4 py-2 text-sm font-semibold transition hover:bg-zinc-700">
                      Promeni sliku
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleAvatarFile(file);
                        }}
                      />
                    </label>
                  </div>

                  <div className="mt-6 border-t border-zinc-800 pt-5">
                    <h3 className="mb-3 font-semibold">Promena lozinke</h3>

                    <div className="space-y-3">
                      <input
                        type="password"
                        value={oldPassword}
                        onChange={(e) => setOldPassword(e.target.value)}
                        placeholder="Stara lozinka"
                        className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-sm outline-none"
                      />

                      <input
                        type="password"
                        value={newPasswordOne}
                        onChange={(e) => setNewPasswordOne(e.target.value)}
                        placeholder="Nova lozinka"
                        className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-sm outline-none"
                      />

                      <input
                        type="password"
                        value={newPasswordTwo}
                        onChange={(e) => setNewPasswordTwo(e.target.value)}
                        placeholder="Ponovi novu lozinku"
                        className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-sm outline-none"
                      />

                      <button
                        onClick={changePassword}
                        disabled={profileLoading}
                        className="w-full rounded-xl bg-green-700 px-4 py-3 font-semibold transition hover:bg-green-600"
                      >
                        {profileLoading ? "Sačekajte..." : "Promeni lozinku"}
                      </button>
                    </div>
                  </div>

                  {profileMessage && (
                    <p className="mt-4 text-center text-sm text-zinc-300">
                      {profileMessage}
                    </p>
                  )}

                  <button
                    onClick={logout}
                    className="mt-5 w-full rounded-xl bg-zinc-800 px-4 py-3 font-semibold transition hover:bg-zinc-700"
                  >
                    Logout
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="rounded-2xl bg-zinc-900 p-4 sm:p-6">
          {isOutreach && (
            <div className="mb-4 flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-4 lg:flex-row lg:items-end">
              <div className="block min-w-0 flex-1">
                <span className="mb-1 block text-sm text-zinc-400">
                  Outreach Email Account
                </span>
                {senderEmails.length === 0 ? (
                  <p className="text-sm text-amber-400">
                    Dodaj Google Workspace nalog da vidiš njegove pretrage.
                  </p>
                ) : (
                  <div ref={accountDropdownRef} className="relative">
                    <button
                      type="button"
                      onClick={() =>
                        setAccountDropdownOpen((open) => !open)
                      }
                      className="flex w-full items-center justify-between gap-3 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-left"
                    >
                      <span className="min-w-0 truncate">
                        {senderEmails.find(
                          (item) => item.id === selectedSenderEmailId
                        )?.email || "Izaberi nalog"}
                      </span>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-zinc-400 transition ${
                          accountDropdownOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                    {accountDropdownOpen && (
                      <ul className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 py-1 shadow-xl">
                        {senderEmails.map((item) => (
                          <li key={item.id}>
                            <div
                              className={`flex items-center gap-2 px-2 py-1 ${
                                item.id === selectedSenderEmailId
                                  ? "bg-zinc-800"
                                  : ""
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  handleOutreachAccountChange(item.id);
                                  setAccountDropdownOpen(false);
                                }}
                                className="min-w-0 flex-1 truncate rounded-lg px-2 py-2 text-left hover:bg-zinc-800"
                              >
                                {item.email}
                              </button>
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setAccountActionError("");
                                  setAccountToDelete(item);
                                  setAccountDropdownOpen(false);
                                }}
                                className="shrink-0 rounded-lg p-2 text-zinc-400 transition hover:bg-red-950 hover:text-red-300"
                                title="Obriši nalog"
                                aria-label={`Obriši ${item.email}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setAccountActionError("");
                  setAddAccountOpen(true);
                }}
                className="rounded-xl bg-zinc-800 px-4 py-3 text-sm font-semibold transition hover:bg-zinc-700"
              >
                Add Email Account
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!selectedSenderEmailId) return;
                  setAccountActionError("");
                  setSettingsOpen(true);
                }}
                disabled={!selectedSenderEmailId}
                className="rounded-xl bg-zinc-800 px-4 py-3 text-sm font-semibold transition hover:bg-zinc-700 disabled:opacity-50"
              >
                Settings / Podešavanje
              </button>
              <button
                type="button"
                onClick={async () => {
                  setRunLoading(true);
                  setAccountActionError("");
                  try {
                    const response = await authFetch("/api/outreach/run", {
                      method: "POST",
                    });
                    const data = await response.json();
                    if (!response.ok) {
                      throw new Error(data.error || "Outreach run nije uspeo.");
                    }
                  } catch (error) {
                    setAccountActionError(requestErrorMessage(error));
                  } finally {
                    setRunLoading(false);
                    if (activeHistoryId) {
                      const merged = await mergeOutreachEnrollments(
                        activeHistoryId,
                        leads
                      );
                      setLeads(merged);
                    }
                  }
                }}
                disabled={runLoading || !selectedSenderEmailId}
                className="rounded-xl bg-zinc-800 px-4 py-3 text-sm font-semibold transition hover:bg-zinc-700 disabled:opacity-50"
              >
                {runLoading ? "Šaljem..." : "Pokreni sada"}
              </button>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
            <input
              value={profession}
              onChange={(e) => setProfession(e.target.value)}
              autoComplete="off"
              className="rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
              placeholder="Delatnost"
            />

            <input
              value={city}
              onChange={(e) => setCity(e.target.value)}
              autoComplete="off"
              className="rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
              placeholder="Grad (npr. Beograd)"
            />

            <input
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              autoComplete="off"
              className="rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
              placeholder="Država (npr. Srbija)"
            />

            <div className="flex gap-2 sm:col-span-2 lg:col-span-1">
            <input
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              autoComplete="off"
              className="min-w-0 flex-1 rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
              placeholder="Broj firmi"
              type="number"
              min={1}
            />

            <button
              type="button"
              onClick={() => setFiltersOpen((open) => !open)}
              className={`shrink-0 rounded-xl border px-4 py-3 font-semibold transition ${
                filtersOpen
                  ? "border-white bg-white text-black"
                  : "border-zinc-700 bg-zinc-950 text-white hover:bg-zinc-800"
              }`}
            >
              Filteri
            </button>
            </div>
          </div>

          {filtersOpen && (
            <div className="mt-3 grid gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className="block">
                <span className="mb-1 block text-sm text-zinc-400">Web sajt</span>
                <select
                  value={websiteFilter}
                  onChange={(e) =>
                    setWebsiteFilter(parseWebsiteFilter(e.target.value))
                  }
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3"
                >
                  <option value="any">Svejedno</option>
                  <option value="required">Mora imati sajt</option>
                  <option value="forbidden">Ne sme imati sajt</option>
                </select>
              </label>

              <label className="block">
                <span className="mb-1 block text-sm text-zinc-400">
                  Min. broj recenzija
                </span>
                <input
                  value={reviewsMin}
                  onChange={(e) => setReviewsMin(e.target.value)}
                  autoComplete="off"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3"
                  placeholder="npr. 20"
                  type="number"
                  min={0}
                />
              </label>

              <label className="block">
                <span className="mb-1 block text-sm text-zinc-400">
                  Max. broj recenzija
                </span>
                <input
                  value={reviewsMax}
                  onChange={(e) => setReviewsMax(e.target.value)}
                  autoComplete="off"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3"
                  placeholder="npr. 300"
                  type="number"
                  min={0}
                />
              </label>

              <div className="sm:col-span-2 lg:col-span-3">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
                  <div className="flex-1">
                    <span className="mb-1 block text-sm text-zinc-400">
                      Šablon propozala
                    </span>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <button
                        type="button"
                        onClick={openCreateTemplateModal}
                        className="rounded-xl bg-zinc-800 px-4 py-3 text-sm font-semibold transition hover:bg-zinc-700"
                      >
                        Napravi šablon
                      </button>
                      <button
                        type="button"
                        onClick={openSelectTemplateModal}
                        disabled={templatesLoading}
                        className="rounded-xl bg-zinc-800 px-4 py-3 text-sm font-semibold transition hover:bg-zinc-700 disabled:opacity-50"
                      >
                        Izaberi šablon
                      </button>
                      {(proposalExampleFilename || activeTemplateId) && (
                        <button
                          type="button"
                          onClick={() => void clearActiveTemplate()}
                          className="shrink-0 rounded-xl bg-zinc-800 px-4 py-3 text-sm font-semibold transition hover:bg-zinc-700"
                        >
                          Ukloni
                        </button>
                      )}
                    </div>
                    {templatesLoading && (
                      <p className="mt-2 text-sm text-zinc-400">
                        Učitavam šablone...
                      </p>
                    )}
                    {proposalExampleFilename && (
                      <p className="mt-2 text-sm text-emerald-400">
                        Aktivan šablon: {proposalExampleFilename}
                      </p>
                    )}
                    {templateActionError && !createTemplateModalOpen && !editTemplateModalOpen && !selectTemplateModalOpen && (
                      <p className="mt-2 text-sm text-red-400">
                        {templateActionError}
                      </p>
                    )}
                    <p className="mt-2 text-xs text-zinc-500">
                      Ako ne izabereš šablon, propozal se generiše automatski
                      kao do sada.
                    </p>
                  </div>

                  <label className="flex shrink-0 cursor-pointer items-center gap-3 self-start rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 lg:mt-6">
                    <input
                      type="checkbox"
                      checked={extractEmail}
                      onChange={(e) => setExtractEmail(e.target.checked)}
                      className="h-4 w-4 rounded border-zinc-600 bg-zinc-950"
                    />
                    <span className="text-sm font-medium text-zinc-200">
                      Email i vlasnik sa sajta
                    </span>
                  </label>
                </div>
              </div>
            </div>
          )}

          {searchError && (
            <p className="mt-4 text-sm text-red-400">{searchError}</p>
          )}

          {uploadNotice && (
            <p className="mt-4 text-sm text-zinc-300">{uploadNotice}</p>
          )}

          <div className="mt-4 flex flex-col gap-3 sm:mt-5 sm:flex-row">
            <button
              onClick={generateLeads}
              disabled={!canSearch || loading || uploadLoading}
              className={`rounded-xl px-6 py-3 font-semibold transition sm:flex-1 lg:flex-none ${
                canSearch && !uploadLoading
                  ? "bg-white text-black hover:opacity-90"
                  : "cursor-not-allowed bg-zinc-700 text-zinc-400"
              }`}
            >
              {loading ? "Učitavanje..." : "Pretraži"}
            </button>

            <button
              onClick={toggleHistory}
              disabled={uploadLoading}
              className={`rounded-xl px-6 py-3 font-semibold transition sm:flex-1 lg:flex-none ${
                historyOpen
                  ? "bg-white text-black hover:opacity-90"
                  : "bg-zinc-800 text-white hover:bg-zinc-700"
              }`}
            >
              {historyOpen ? "Zatvori istoriju" : "Istorija"}
            </button>

            {isOutreach && (
              <>
                <input
                  ref={leadUploadInputRef}
                  type="file"
                  accept={LEAD_UPLOAD_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadLeads(e.target.files?.[0]);
                  }}
                />
                <button
                  onClick={() => leadUploadInputRef.current?.click()}
                  disabled={!selectedSenderEmailId || loading || uploadLoading}
                  title={
                    selectedSenderEmailId
                      ? "Upload Excel leadova"
                      : "Izaberi Outreach nalog"
                  }
                  className={`rounded-xl px-6 py-3 font-semibold transition sm:flex-1 lg:flex-none ${
                    selectedSenderEmailId && !loading && !uploadLoading
                      ? "bg-zinc-800 text-white hover:bg-zinc-700"
                      : "cursor-not-allowed bg-zinc-700 text-zinc-400"
                  }`}
                >
                  {uploadLoading ? "Učitavanje..." : "Upload lead"}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="mt-8 flex flex-col-reverse gap-8">
          <div
            ref={leadsSectionRef}
            className="scroll-mt-24"
            id="leads-section"
          >
          {activeHistoryId && (
            <div className="mb-4 rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm text-zinc-300">
              Prikaz pretrage:{" "}
              <span className="font-semibold text-white">
                {history.find((item) => item.id === activeHistoryId)?.title ||
                  `${activeProfession} · ${activeCity}`}
              </span>
              {leads.length > 0 && (
                <span className="ml-2 text-zinc-500">· {leads.length} leadova</span>
              )}
            </div>
          )}

          {leads.length > 0 && !isOutreach && (
              <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 sm:flex-row sm:items-end sm:justify-between">
                <label className="block min-w-0 flex-1">
                  <span className="mb-1 block text-sm text-zinc-400">
                    Pošalji sa mejla
                  </span>
                  {senderEmails.length === 0 ? (
                    <p className="text-sm text-amber-400">
                      Nema dodatih mejlova.{" "}
                      <Link href="/settings" className="underline">
                        Dodaj u settings
                      </Link>
                    </p>
                  ) : (
                    <select
                      value={selectedSenderEmailId}
                      onChange={(e) => handleSenderChange(e.target.value)}
                      className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                    >
                      {senderEmails.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.email}
                        </option>
                      ))}
                    </select>
                  )}
                </label>

                <p className="text-xs text-zinc-500 sm:max-w-xs">
                  Izaberi Titan mejl (SMTP_USER), zatim klikni SEND pored
                  leada. Preview se prikazuje pre slanja.
                </p>
              </div>
            )}

            <div className="mt-6 space-y-4 lg:hidden">
              {leads.length === 0 ? (
                <p className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-8 text-center text-sm text-zinc-400">
                  Nema rezultata. Pokrenite pretragu.
                </p>
              ) : (
                leads.map((lead, index) => {
                  const uploaded = isUploadedLead(lead);
                  const incomplete =
                    uploaded && !isOutreachEligibleLead(lead);

                  return (
                  <article
                    key={leadKey(lead, index)}
                    className={`rounded-2xl border p-4 ${
                      incomplete
                        ? "border-red-700 bg-red-950/40"
                        : "border-zinc-800 bg-zinc-900/60"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-zinc-500">
                          #{index + 1}
                        </div>
                        <label className="mt-1 block">
                          <span className="mb-1 block text-xs text-zinc-500">
                            Firma
                          </span>
                          <input
                            value={lead.name}
                            onChange={(e) =>
                              updateLead(index, "name", e.target.value)
                            }
                            className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm font-semibold outline-none focus:border-zinc-500"
                          />
                        </label>
                        {!uploaded && lead.address ? (
                          <p className="mt-1 text-sm text-zinc-400">
                            {lead.address}
                          </p>
                        ) : null}
                        {!uploaded && (lead.reviews ?? 0) > 0 && (
                          <p className="mt-1 text-xs text-zinc-500">
                            {lead.reviews} recenzija
                            {lead.rating != null ? ` · ${lead.rating}` : ""}
                          </p>
                        )}
                      </div>

                      {!uploaded && (
                        <a
                          href={lead.googleMapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 rounded-lg bg-zinc-800 px-3 py-2 text-xs text-blue-400"
                        >
                          Maps
                        </a>
                      )}
                    </div>

                    <div className="mt-4 grid gap-3">
                      <div>
                        <label className="mb-1 block text-xs text-zinc-500">
                          Vlasnik
                        </label>
                        <input
                          value={lead.owner}
                          onChange={(e) =>
                            updateLead(index, "owner", e.target.value)
                          }
                          placeholder="Ime vlasnika"
                          className={`w-full rounded-lg border bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-zinc-500 ${
                            incomplete
                              ? "border-red-600"
                              : "border-zinc-700"
                          }`}
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-xs text-zinc-500">
                          Email
                        </label>
                        <input
                          value={lead.email}
                          onChange={(e) =>
                            updateLead(index, "email", e.target.value)
                          }
                          placeholder="Email"
                          type="email"
                          className={`w-full rounded-lg border bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-zinc-500 ${
                            incomplete
                              ? "border-red-600"
                              : "border-zinc-700"
                          }`}
                        />
                        {incomplete ? (
                          <p className="mt-1 text-xs text-red-400">
                            Ispravi email ili ime vlasnika da bi lead ušao u
                            sekvencu.
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-3">
                      {!uploaded && (
                        <button
                          onClick={() => openSendModal(lead, index)}
                          disabled={!canSendToLead(lead)}
                          title={
                            !senderEmails.length
                              ? "Dodaj sender mejl u settings"
                              : !isValidRecipientEmail(lead.email)
                                ? "Unesite ispravan email primaoca"
                                : "Pošalji propozal"
                          }
                          className="rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold transition hover:bg-green-600 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                        >
                          SEND
                        </button>
                      )}

                      <div className="flex items-center gap-4 text-sm">
                        <span className="text-xs text-zinc-500">Mejlovi:</span>
                        {isOutreach
                          ? (
                              [
                                ["email1", "1"],
                                ["email2", "2"],
                                ["email3", "3"],
                                ["email4", "4"],
                              ] as const
                            ).map(([field, label]) => (
                              <label
                                key={field}
                                className="flex flex-col items-center gap-1"
                              >
                                <input
                                  type="checkbox"
                                  checked={Boolean(
                                    lead.outreachSequence?.[field]
                                  )}
                                  readOnly
                                  disabled
                                  className="h-5 w-5 accent-green-500"
                                />
                                <span className="text-[10px] text-zinc-500">
                                  {label}
                                  {formatShortDate(
                                    lead.outreachSequence?.[field] || null
                                  )
                                    ? ` · ${formatShortDate(
                                        lead.outreachSequence?.[field] || null
                                      )}`
                                    : ""}
                                </span>
                              </label>
                            ))
                          : (["first", "second", "third"] as const).map(
                          (field, mailIndex) => (
                            <label
                              key={field}
                              className="flex flex-col items-center gap-1"
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(lead.sentEmails?.[field])}
                                onChange={() =>
                                  toggleSentEmail(index, field)
                                }
                                className="h-5 w-5 cursor-pointer accent-green-500"
                              />
                              <span className="text-[10px] text-zinc-500">
                                {mailIndex + 1}
                                {formatShortDate(
                                  lead.sentEmails?.[field] || null
                                )
                                  ? ` · ${formatShortDate(lead.sentEmails?.[field] || null)}`
                                  : ""}
                              </span>
                            </label>
                          )
                        )}
                      </div>
                    </div>
                  </article>
                  );
                })
              )}
            </div>

            <div className="mt-8 hidden overflow-x-auto rounded-2xl border border-zinc-800 lg:block">
              <table
                className={`w-full text-left ${
                  isUploadedLeadView ? "min-w-[760px]" : "min-w-[980px]"
                }`}
              >
                <thead className="bg-zinc-900">
                  <tr>
                    <th className="px-4 py-4 text-center">RB</th>
                    <th className="px-4 py-4">Firma</th>
                    <th className="px-4 py-4">Vlasnik</th>
                    <th className="px-4 py-4">Email</th>
                    {!isUploadedLeadView && (
                      <>
                        <th className="px-4 py-4 text-center">Google Maps</th>
                        <th className="px-4 py-4 text-center">Send</th>
                      </>
                    )}
                    <th className="px-4 py-4 text-center" colSpan={isOutreach ? 4 : 3}>
                      poslati mejlovi
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {leads.map((lead, index) => {
                    const uploaded = isUploadedLead(lead);
                    const incomplete =
                      uploaded && !isOutreachEligibleLead(lead);

                    return (
                    <tr
                      key={leadKey(lead, index)}
                      className={`border-t transition ${
                        incomplete
                          ? "border-red-800 bg-red-950/35 hover:bg-red-950/50"
                          : "border-zinc-800 hover:bg-zinc-900/50"
                      }`}
                    >
                      <td className="px-4 py-4 text-center font-semibold text-zinc-400">
                        {index + 1}
                      </td>

                      <td className="px-4 py-4">
                        <input
                          value={lead.name}
                          onChange={(e) =>
                            updateLead(index, "name", e.target.value)
                          }
                          className="w-full min-w-[160px] rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm font-medium outline-none focus:border-zinc-500"
                        />

                        {!uploaded && lead.address ? (
                          <div className="mt-1 text-sm text-zinc-400">
                            {lead.address}
                          </div>
                        ) : null}

                        {!uploaded && (lead.reviews ?? 0) > 0 && (
                          <div className="mt-1 text-xs text-zinc-500">
                            {lead.reviews} recenzija
                            {lead.rating != null ? ` · ${lead.rating}` : ""}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-4">
                        <input
                          value={lead.owner}
                          onChange={(e) =>
                            updateLead(index, "owner", e.target.value)
                          }
                          placeholder="Ime vlasnika"
                          className={`w-full min-w-[140px] rounded-lg border bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-zinc-500 ${
                            incomplete ? "border-red-600" : "border-zinc-700"
                          }`}
                        />
                      </td>

                      <td className="px-4 py-4">
                        <input
                          value={lead.email}
                          onChange={(e) =>
                            updateLead(index, "email", e.target.value)
                          }
                          placeholder="Email"
                          className={`w-full min-w-[190px] rounded-lg border bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-zinc-500 ${
                            incomplete ? "border-red-600" : "border-zinc-700"
                          }`}
                        />
                        {incomplete ? (
                          <div className="mt-1 text-xs text-red-400">
                            Ispravi email ili ime vlasnika
                          </div>
                        ) : null}
                      </td>

                      {!uploaded && (
                        <>
                          <td className="px-4 py-4 text-center">
                            <a
                              href={lead.googleMapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-400 underline"
                            >
                              Otvori
                            </a>
                          </td>

                          <td className="px-4 py-4 text-center">
                            <button
                              onClick={() => openSendModal(lead, index)}
                              disabled={!canSendToLead(lead)}
                              title={
                                !senderEmails.length
                                  ? "Dodaj sender mejl u settings"
                                  : !isValidRecipientEmail(lead.email)
                                    ? "Unesite ispravan email primaoca"
                                    : "Pošalji propozal"
                              }
                              className="rounded-lg bg-green-700 px-4 py-2 font-semibold transition hover:bg-green-600 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                            >
                              SEND
                            </button>
                          </td>
                        </>
                      )}

                      {(isOutreach
                        ? (["email1", "email2", "email3", "email4"] as const)
                        : (["first", "second", "third"] as const)
                      ).map((field) => (
                        <td
                          key={field}
                          className="border-l border-zinc-800 px-4 py-4 text-center"
                        >
                          <input
                            type="checkbox"
                            checked={
                              isOutreach
                                ? Boolean(
                                    lead.outreachSequence?.[
                                      field as "email1" | "email2" | "email3" | "email4"
                                    ]
                                  )
                                : Boolean(
                                    lead.sentEmails?.[
                                      field as "first" | "second" | "third"
                                    ]
                                  )
                            }
                            onChange={() => {
                              if (!isOutreach) {
                                toggleSentEmail(
                                  index,
                                  field as "first" | "second" | "third"
                                );
                              }
                            }}
                            readOnly={isOutreach}
                            disabled={isOutreach}
                            className={`h-5 w-5 accent-green-500 ${
                              isOutreach ? "" : "cursor-pointer"
                            }`}
                          />

                          <div className="mt-1 min-h-[20px] text-sm text-zinc-300">
                            {formatShortDate(
                              isOutreach
                                ? lead.outreachSequence?.[
                                    field as "email1" | "email2" | "email3" | "email4"
                                  ] || null
                                : lead.sentEmails?.[
                                    field as "first" | "second" | "third"
                                  ] || null
                            )}
                          </div>
                        </td>
                      ))}
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {historyOpen && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
              <h2 className="mb-4 text-2xl font-bold">Istorija pretraga</h2>

              {historyLoading ? (
                <p className="text-zinc-400">Učitavanje istorije...</p>
              ) : history.length === 0 ? (
                <p className="text-zinc-400">Još nema sačuvanih pretraga.</p>
              ) : (
                <div className="space-y-3">
                  {history.map((item) => {
                    const itemLeadCount = parseHistoryLeads(item.leads).length;
                    const isOpening = historyItemLoadingId === item.id;

                    return (
                      <div
                        key={item.id}
                        className={`flex flex-col gap-3 rounded-xl border px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5 ${
                          activeHistoryId === item.id
                            ? "border-white bg-zinc-800"
                            : "border-zinc-800 bg-zinc-950"
                        }`}
                      >
                        <div className="min-w-0 font-semibold">
                          {item.title}
                          <span className="mt-1 block text-xs font-normal text-zinc-500">
                            {itemLeadCount} leadova
                            {isOutreach
                              ? ` · ${item.outreach_enabled ? "Outreach ON" : "Outreach OFF"}`
                              : ""}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-3 sm:justify-end sm:gap-4">
                          <div className="text-sm text-zinc-400">
                            {formatOnlyDate(item.created_at)}
                          </div>

                          <button
                            type="button"
                            onClick={() => void openHistoryItem(item)}
                            disabled={Boolean(historyItemLoadingId)}
                            className="rounded-lg bg-white px-4 py-2 text-xs font-semibold text-black transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isOpening ? "Učitavam..." : "Otvori"}
                          </button>

                          {isOutreach && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void toggleOutreachSearch(
                                  item,
                                  !item.outreach_enabled
                                );
                              }}
                              disabled={toggleLoadingId === item.id}
                              className={`rounded-lg px-3 py-2 text-xs font-semibold ${
                                item.outreach_enabled
                                  ? "bg-green-700 text-white"
                                  : "bg-zinc-800 text-zinc-300"
                              }`}
                            >
                              {toggleLoadingId === item.id
                                ? "..."
                                : item.outreach_enabled
                                  ? "ON"
                                  : "OFF"}
                            </button>
                          )}

                          {!isOutreach && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                openShareModal(item);
                              }}
                              className="flex items-center justify-center rounded-lg bg-zinc-800 px-3 py-2 transition hover:bg-zinc-700"
                              title="Podeli"
                            >
                              <Share2 size={18} color="white" />
                            </button>
                          )}

                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              askDeleteHistory(item);
                            }}
                            className="rounded-lg bg-red-950 px-3 py-2 text-red-300 transition hover:bg-red-900"
                            title="Obriši"
                          >
                            🗑
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {addAccountOpen && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Add Email Account</h3>
              <p className="mt-2 text-sm text-zinc-400">
                Google Workspace nalog + App Password. SMTP/IMAP se podešavaju
                kao Gmail (smtp.gmail.com / imap.gmail.com).
              </p>
              <input
                type="email"
                value={newAccountEmail}
                onChange={(e) => setNewAccountEmail(e.target.value)}
                placeholder="outreach1@domain.com"
                className="mt-4 w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
              />
              <input
                type="password"
                value={newAccountPassword}
                onChange={(e) => setNewAccountPassword(e.target.value)}
                placeholder="Google App Password"
                className="mt-3 w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
              />
              {accountActionError && (
                <p className="mt-3 text-sm text-red-400">{accountActionError}</p>
              )}
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setAddAccountOpen(false)}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold"
                >
                  Otkaži
                </button>
                <button
                  type="button"
                  onClick={() => void addOutreachAccount()}
                  disabled={accountActionLoading}
                  className="rounded-xl bg-green-700 px-5 py-3 font-semibold"
                >
                  {accountActionLoading ? "Čuvanje..." : "Sačuvaj"}
                </button>
              </div>
            </div>
          </div>
        )}

        {accountToDelete && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Brisanje naloga</h3>
              <p className="mt-3 text-zinc-300">
                Da li ste sigurni da želite trajno obrisati ovaj outreach
                nalog? Sekvence i podešavanja vezana za njega će takođe biti
                obrisani.
              </p>
              <p className="mt-2 font-semibold text-white">
                {accountToDelete.email}
              </p>
              {accountActionError && (
                <p className="mt-3 text-sm text-red-400">{accountActionError}</p>
              )}
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setAccountToDelete(null);
                    setAccountActionError("");
                  }}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                >
                  Otkaži
                </button>
                <button
                  type="button"
                  onClick={() => void deleteOutreachAccount()}
                  disabled={accountDeleteLoading}
                  className="rounded-xl bg-red-700 px-5 py-3 font-semibold transition hover:bg-red-800 disabled:opacity-50"
                >
                  {accountDeleteLoading ? "Brisanje..." : "Obriši"}
                </button>
              </div>
            </div>
          </div>
        )}

        {settingsOpen && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Outreach Settings</h3>
              <p className="mt-2 text-sm text-zinc-400">
                Podešavanja važe samo za izabrani Outreach nalog.
              </p>
              {settingsLoading ? (
                <p className="mt-4 text-zinc-400">Učitavanje...</p>
              ) : (
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-sm text-zinc-400">
                      Daily New Email Limit
                    </span>
                    <input
                      type="number"
                      min={0}
                      value={outreachSettings.daily_new_email_limit}
                      onChange={(e) =>
                        setOutreachSettings((prev) => ({
                          ...prev,
                          daily_new_email_limit:
                            Number.parseInt(e.target.value, 10) || 0,
                        }))
                      }
                      className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                    />
                    <span className="mt-1 block text-xs text-zinc-500">
                      Broji samo Email 1 i Email 3 (novi threadovi).
                    </span>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-sm text-zinc-400">
                      Timezone
                    </span>
                    <select
                      value={outreachSettings.timezone}
                      onChange={(e) =>
                        setOutreachSettings((prev) => ({
                          ...prev,
                          timezone: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                    >
                      {OUTREACH_TIMEZONES.map((zone) => (
                        <option key={zone} value={zone}>
                          {zone}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-sm text-zinc-400">
                      Send from
                    </span>
                    <input
                      type="time"
                      value={outreachSettings.send_from}
                      onChange={(e) =>
                        setOutreachSettings((prev) => ({
                          ...prev,
                          send_from: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-sm text-zinc-400">
                      Send until
                    </span>
                    <input
                      type="time"
                      value={outreachSettings.send_until}
                      onChange={(e) =>
                        setOutreachSettings((prev) => ({
                          ...prev,
                          send_until: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-sm text-zinc-400">
                      Delay Between Sends (min)
                    </span>
                    <input
                      type="number"
                      min={0}
                      value={outreachSettings.delay_between_sends_minutes}
                      onChange={(e) =>
                        setOutreachSettings((prev) => ({
                          ...prev,
                          delay_between_sends_minutes:
                            Number.parseInt(e.target.value, 10) || 0,
                        }))
                      }
                      className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                    />
                  </label>
                  <label className="flex items-center gap-3 self-end rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3">
                    <input
                      type="checkbox"
                      checked={outreachSettings.send_weekends}
                      onChange={(e) =>
                        setOutreachSettings((prev) => ({
                          ...prev,
                          send_weekends: e.target.checked,
                        }))
                      }
                      className="h-4 w-4"
                    />
                    <span className="text-sm">Šalji vikendom</span>
                  </label>
                  {([1, 2, 3, 4] as const).map((step) => (
                    <div key={step} className="sm:col-span-2 grid gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-1 block text-sm text-zinc-400">
                          Email {step} template
                        </span>
                        <select
                          value={
                            step === 1
                              ? outreachSettings.email_1_template_id || ""
                              : step === 2
                                ? outreachSettings.email_2_template_id || ""
                                : step === 3
                                  ? outreachSettings.email_3_template_id || ""
                                  : outreachSettings.email_4_template_id || ""
                          }
                          onChange={(e) => {
                            const templateId = e.target.value || null;
                            setOutreachSettings((prev) => {
                              if (step === 1) return { ...prev, email_1_template_id: templateId };
                              if (step === 2) return { ...prev, email_2_template_id: templateId };
                              if (step === 3) return { ...prev, email_3_template_id: templateId };
                              return { ...prev, email_4_template_id: templateId };
                            });
                          }}
                          className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                        >
                          <option value="">Izaberi Bez AI šablon</option>
                          {templates
                            .filter((item) => item.name_only)
                            .map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name}
                              </option>
                            ))}
                        </select>
                      </label>
                      {step > 1 && (
                        <label className="block">
                          <span className="mb-1 block text-sm text-zinc-400">
                            Send after (hours)
                          </span>
                          <input
                            type="number"
                            min={0}
                            list="outreach-delay-presets"
                            value={
                              step === 2
                                ? outreachSettings.email_2_delay_hours
                                : step === 3
                                  ? outreachSettings.email_3_delay_hours
                                  : outreachSettings.email_4_delay_hours
                            }
                            onChange={(e) => {
                              const hours = Number.parseInt(e.target.value, 10) || 0;
                              setOutreachSettings((prev) => {
                                if (step === 2) return { ...prev, email_2_delay_hours: hours };
                                if (step === 3) return { ...prev, email_3_delay_hours: hours };
                                return { ...prev, email_4_delay_hours: hours };
                              });
                            }}
                            className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                          />
                        </label>
                      )}
                    </div>
                  ))}
                  <datalist id="outreach-delay-presets">
                    {OUTREACH_DELAY_PRESETS.map((hours) => (
                      <option key={hours} value={hours} />
                    ))}
                  </datalist>
                </div>
              )}
              {accountActionError && (
                <p className="mt-3 text-sm text-red-400">{accountActionError}</p>
              )}
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setSettingsOpen(false)}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold"
                >
                  Zatvori
                </button>
                <button
                  type="button"
                  onClick={() => void saveOutreachSettings()}
                  disabled={settingsSaving || settingsLoading}
                  className="rounded-xl bg-green-700 px-5 py-3 font-semibold"
                >
                  {settingsSaving ? "Čuvanje..." : "Sačuvaj"}
                </button>
              </div>
            </div>
          </div>
        )}

        {senderChangeModalOpen && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Promena mejla</h3>

              <p className="mt-3 text-zinc-300">
                Menjaš mejl za ovu pretragu. Da li želiš da nastaviš?
              </p>

              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={cancelSenderChange}
                  disabled={senderChangeLoading}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                >
                  Ne
                </button>

                <button
                  type="button"
                  onClick={confirmSenderChange}
                  disabled={senderChangeLoading}
                  className="rounded-xl bg-green-700 px-5 py-3 font-semibold transition hover:bg-green-600"
                >
                  {senderChangeLoading ? "Čuvanje..." : "Da, nastavi"}
                </button>
              </div>
            </div>
          </div>
        )}

        {createTemplateModalOpen && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Napravi šablon</h3>

              <label className="mt-4 block">
                <span className="mb-2 block text-sm text-zinc-400">
                  Naziv šablona
                </span>
                <input
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="npr. followup_1"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                />
              </label>

              <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3">
                <input
                  type="checkbox"
                  checked={templateNameOnly}
                  onChange={(e) => setTemplateNameOnly(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-zinc-600 bg-zinc-950"
                />
                <span className="text-sm text-zinc-300">
                  <span className="font-semibold text-zinc-100">Bez AI</span>
                  <span className="mt-1 block text-xs text-zinc-500">
                    Tekst ostaje identičan fajlu. Zameni se samo ono što je
                    označeno placeholderima:{" "}
                    <code className="text-zinc-300">{`{ime}`}</code>,{" "}
                    <code className="text-zinc-300">{`{naziv_firme}`}</code>,{" "}
                    <code className="text-zinc-300">{`{broj_recenzija}`}</code>,{" "}
                    <code className="text-zinc-300">{`{prosecna_ocena}`}</code>,{" "}
                    <code className="text-zinc-300">{`{delatnost}`}</code>.
                  </span>
                </span>
              </label>

              <label className="mt-4 block">
                <span className="mb-2 block text-sm text-zinc-400">
                  Naslov mejla (opciono)
                </span>
                <input
                  value={templateEmailSubject}
                  onChange={(e) => setTemplateEmailSubject(e.target.value)}
                  placeholder="npr. Review Flow for {naziv_firme}"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                />
                <span className="mt-1 block text-xs text-zinc-500">
                  Podržava iste placeholdere. Prazno = standardni naslov.
                </span>
              </label>

              <label className="mt-4 block">
                <span className="mb-2 block text-sm text-zinc-400">
                  PDF ili DOCX fajl
                </span>
                <input
                  type="file"
                  accept={PROPOSAL_UPLOAD_ACCEPT}
                  onChange={(e) => setTemplateFile(e.target.files?.[0] || null)}
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 file:mr-3 file:rounded-lg file:border-0 file:bg-zinc-700 file:px-3 file:py-1 file:text-sm file:text-white"
                />
              </label>

              {templateActionError && (
                <p className="mt-3 text-sm text-red-400">{templateActionError}</p>
              )}

              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={closeTemplateFormModals}
                  disabled={templateActionLoading}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                >
                  Otkaži
                </button>

                <button
                  type="button"
                  onClick={() => void createTemplate()}
                  disabled={templateActionLoading}
                  className="rounded-xl bg-green-700 px-5 py-3 font-semibold transition hover:bg-green-600"
                >
                  {templateActionLoading ? "Čuvanje..." : "Sačuvaj šablon"}
                </button>
              </div>
            </div>
          </div>
        )}

        {editTemplateModalOpen && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Izmeni šablon</h3>

              <label className="mt-4 block">
                <span className="mb-2 block text-sm text-zinc-400">
                  Naziv šablona
                </span>
                <input
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="npr. followup_1"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                />
              </label>

              <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3">
                <input
                  type="checkbox"
                  checked={templateNameOnly}
                  onChange={(e) => setTemplateNameOnly(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-zinc-600 bg-zinc-950"
                />
                <span className="text-sm text-zinc-300">
                  <span className="font-semibold text-zinc-100">Bez AI</span>
                  <span className="mt-1 block text-xs text-zinc-500">
                    Tekst ostaje identičan fajlu. Zameni se samo ono što je
                    označeno placeholderima:{" "}
                    <code className="text-zinc-300">{`{ime}`}</code>,{" "}
                    <code className="text-zinc-300">{`{naziv_firme}`}</code>,{" "}
                    <code className="text-zinc-300">{`{broj_recenzija}`}</code>,{" "}
                    <code className="text-zinc-300">{`{prosecna_ocena}`}</code>,{" "}
                    <code className="text-zinc-300">{`{delatnost}`}</code>.
                  </span>
                </span>
              </label>

              <label className="mt-4 block">
                <span className="mb-2 block text-sm text-zinc-400">
                  Naslov mejla (opciono)
                </span>
                <input
                  value={templateEmailSubject}
                  onChange={(e) => setTemplateEmailSubject(e.target.value)}
                  placeholder="npr. Review Flow for {naziv_firme}"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3"
                />
                <span className="mt-1 block text-xs text-zinc-500">
                  Podržava iste placeholdere. Prazno = standardni naslov.
                </span>
              </label>

              <label className="mt-4 block">
                <span className="mb-2 block text-sm text-zinc-400">
                  PDF ili DOCX fajl (opciono)
                </span>
                {editingTemplateFilename && (
                  <p className="mb-2 text-xs text-zinc-500">
                    Trenutni fajl: {editingTemplateFilename}
                  </p>
                )}
                <input
                  type="file"
                  accept={PROPOSAL_UPLOAD_ACCEPT}
                  onChange={(e) => setTemplateFile(e.target.files?.[0] || null)}
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 file:mr-3 file:rounded-lg file:border-0 file:bg-zinc-700 file:px-3 file:py-1 file:text-sm file:text-white"
                />
              </label>

              {templateActionError && (
                <p className="mt-3 text-sm text-red-400">{templateActionError}</p>
              )}

              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={closeTemplateFormModals}
                  disabled={templateActionLoading}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                >
                  Otkaži
                </button>

                <button
                  type="button"
                  onClick={() => void updateTemplate()}
                  disabled={templateActionLoading}
                  className="rounded-xl bg-green-700 px-5 py-3 font-semibold transition hover:bg-green-600"
                >
                  {templateActionLoading ? "Čuvanje..." : "Sačuvaj izmene"}
                </button>
              </div>
            </div>
          </div>
        )}

        {selectTemplateModalOpen && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl border border-zinc-800 bg-zinc-900 shadow-xl">
              <div className="border-b border-zinc-800 p-5 sm:p-6">
                <h3 className="text-xl font-bold">Izaberi šablon</h3>
                <p className="mt-2 text-sm text-zinc-400">
                  Jedan aktivan šablon važi za ovu pretragu. Vidljivi su svi
                  timski šabloni.
                </p>
              </div>

              <div className="flex-1 overflow-y-auto p-5 sm:p-6">
                {templates.length === 0 ? (
                  <p className="text-sm text-zinc-400">
                    Nema sačuvanih šablona. Prvo napravi šablon.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {templates.map((template) => {
                      const canDeleteTemplate = user?.id === template.user_id;

                      return (
                      <li
                        key={template.id}
                        className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3"
                      >
                        <input
                          type="radio"
                          name="proposal-template"
                          checked={selectedTemplateId === template.id}
                          onChange={() => setSelectedTemplateId(template.id)}
                          className="h-4 w-4 accent-green-500"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold">{template.name}</p>
                          {template.name_only && (
                            <p className="text-xs text-emerald-400">Bez AI</p>
                          )}
                          {template.original_filename && (
                            <p className="truncate text-xs text-zinc-500">
                              {template.original_filename}
                            </p>
                          )}
                          {template.creator_email && (
                            <p className="truncate text-xs text-zinc-500">
                              Autor: {template.creator_email}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setPreviewTemplate(template)}
                          disabled={templateActionLoading}
                          className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
                          title="Preview šablona"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        {canDeleteTemplate && (
                          <button
                            type="button"
                            onClick={() => openEditTemplateModal(template)}
                            disabled={templateActionLoading}
                            className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
                            title="Izmeni šablon"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                        )}
                        {canDeleteTemplate && (
                        <button
                          type="button"
                          onClick={() => void deleteTemplate(template.id)}
                          disabled={templateActionLoading}
                          className="rounded-lg p-2 text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                          title="Obriši šablon"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                        )}
                      </li>
                      );
                    })}
                  </ul>
                )}

                {templateActionError && (
                  <p className="mt-4 text-sm text-red-400">{templateActionError}</p>
                )}
              </div>

              <div className="border-t border-zinc-800 p-5 sm:p-6">
                <div className="flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setSelectTemplateModalOpen(false)}
                    disabled={templateActionLoading}
                    className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                  >
                    Otkaži
                  </button>

                  <button
                    type="button"
                    onClick={() => void applySelectedTemplate()}
                    disabled={templateActionLoading || !selectedTemplateId}
                    className="rounded-xl bg-green-700 px-5 py-3 font-semibold transition hover:bg-green-600 disabled:opacity-50"
                  >
                    {templateActionLoading ? "Primena..." : "Primeni"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {previewTemplate && (
          <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-zinc-800 bg-zinc-900 shadow-xl">
              <div className="border-b border-zinc-800 p-5 sm:p-6">
                <h3 className="text-xl font-bold">Preview: {previewTemplate.name}</h3>
                <p className="mt-2 text-sm text-zinc-400">
                  Tačan tekst šablona kako je sačuvan iz fajla.
                </p>
              </div>

              <div className="flex-1 overflow-y-auto p-5 sm:p-6">
                <pre className="whitespace-pre-wrap font-sans text-sm leading-6 text-zinc-200">
                  {previewTemplate.content_text}
                </pre>
              </div>

              <div className="border-t border-zinc-800 p-5 sm:p-6">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setPreviewTemplate(null)}
                    className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                  >
                    Zatvori
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {sendModalOpen && sendModalLeadIndex !== null && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl border border-zinc-800 bg-zinc-900 shadow-xl">
              <div className="border-b border-zinc-800 p-5 sm:p-6">
                <h3 className="text-xl font-bold">Preview i slanje mejla</h3>
                <p className="mt-2 text-sm text-zinc-400">
                  Za: {leads[sendModalLeadIndex]?.email || "—"}
                </p>
                <p className="mt-1 text-sm text-zinc-400">
                  Sa:{" "}
                  {senderEmails.find((item) => item.id === selectedSenderEmailId)
                    ?.email || "—"}
                </p>
                {leads[sendModalLeadIndex]?.sentEmails?.first && (
                  <p className="mt-2 text-sm text-amber-400">
                    Ovo će biti poslato kao reply na poslednji mejl ovom leadu.
                  </p>
                )}
              </div>

              <div className="overflow-y-auto p-5 sm:p-6">
                {sendModalLoading ? (
                  <p className="text-zinc-400">Generišem preview...</p>
                ) : sendModalError && !sendModalPreview ? (
                  <p className="text-red-400">{sendModalError}</p>
                ) : (
                  <>
                    {!sendModalLoading && sendModalPreview && (
                      <div className="mb-4 flex justify-end">
                        <button
                          type="button"
                          onClick={() => setSendModalEditing((value) => !value)}
                          className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                            sendModalEditing
                              ? "bg-green-700 text-white"
                              : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                          }`}
                          title={
                            sendModalEditing
                              ? "Završi izmenu"
                              : "Izmeni subject i tekst pre slanja"
                          }
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          {sendModalEditing ? "Gotovo" : "Izmeni"}
                        </button>
                      </div>
                    )}

                    <div className="mb-4">
                      <span className="mb-1 block text-xs uppercase tracking-wide text-zinc-500">
                        Subject
                      </span>
                      {sendModalEditing ? (
                        <input
                          value={sendModalSubject}
                          onChange={(e) => setSendModalSubject(e.target.value)}
                          className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-sm outline-none focus:border-zinc-500"
                        />
                      ) : (
                        <p className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm">
                          {sendModalSubject || "—"}
                        </p>
                      )}
                    </div>

                    <div>
                      <span className="mb-1 block text-xs uppercase tracking-wide text-zinc-500">
                        Sadržaj
                      </span>
                      {sendModalEditing ? (
                        <textarea
                          value={sendModalPreview}
                          onChange={(e) => setSendModalPreview(e.target.value)}
                          rows={16}
                          className="max-h-[45vh] w-full resize-y rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-4 text-sm leading-relaxed outline-none focus:border-zinc-500"
                        />
                      ) : (
                        <pre className="max-h-[45vh] overflow-y-auto whitespace-pre-wrap rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-4 text-sm leading-relaxed">
                          {sendModalPreview}
                        </pre>
                      )}
                    </div>

                    {sendModalError && (
                      <p className="mt-4 text-sm text-red-400">{sendModalError}</p>
                    )}
                  </>
                )}
              </div>

              <div className="flex justify-end gap-3 border-t border-zinc-800 p-5 sm:p-6">
                <button
                  onClick={closeSendModal}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                >
                  Otkaži
                </button>

                <button
                  onClick={confirmSendEmail}
                  disabled={
                    sendModalLoading ||
                    sendModalSending ||
                    !sendModalPreview.trim() ||
                    !sendModalSubject.trim()
                  }
                  className="rounded-xl bg-green-700 px-5 py-3 font-semibold transition hover:bg-green-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {sendModalSending ? "Slanje..." : "Send"}
                </button>
              </div>
            </div>
          </div>
        )}

        {shareModalOpen && shareTarget && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Podeli pretragu</h3>

              <p className="mt-3 text-zinc-300">
                Unesite email korisnika kome želite da podelite ovu pretragu.
              </p>

              <p className="mt-2 font-semibold text-white">
                {shareTarget.title}
              </p>

              <input
                value={shareEmail}
                onChange={(e) => setShareEmail(e.target.value)}
                placeholder="email korisnika"
                className="mt-5 w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 outline-none"
              />

              {shareMessage && (
                <p className="mt-3 text-sm text-zinc-300">{shareMessage}</p>
              )}

              <div className="mt-6 flex justify-end gap-3">
                <button
                  onClick={() => {
                    setShareModalOpen(false);
                    setShareTarget(null);
                    setShareEmail("");
                    setShareMessage("");
                  }}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                >
                  Otkaži
                </button>

                <button
                  onClick={confirmShare}
                  disabled={shareLoading}
                  className="rounded-xl bg-green-700 px-5 py-3 font-semibold transition hover:bg-green-600"
                >
                  {shareLoading ? "Slanje..." : "Pošalji"}
                </button>
              </div>
            </div>
          </div>
        )}

        {deleteModalOpen && selectedHistory && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center sm:p-6">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Brisanje pretrage</h3>

              <p className="mt-3 text-zinc-300">
                Da li ste sigurni da želite trajno obrisati ovu pretragu?
              </p>

              <p className="mt-2 font-semibold text-white">
                {selectedHistory.title}
              </p>

              <div className="mt-6 flex justify-end gap-3">
                <button
                  onClick={() => {
                    setDeleteModalOpen(false);
                    setSelectedHistory(null);
                  }}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                >
                  Otkaži
                </button>

                <button
                  onClick={confirmDeleteHistory}
                  disabled={deleteLoading}
                  className="rounded-xl bg-red-700 px-5 py-3 font-semibold transition hover:bg-red-800"
                >
                  {deleteLoading ? "Brisanje..." : "Obriši"}
                </button>
              </div>
            </div>
          </div>
        )}

        {cropModalOpen && selectedAvatarImage && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-4 sm:items-center sm:p-6">
            <div className="max-h-[95vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-zinc-800 bg-zinc-900 p-5 shadow-xl sm:p-6">
              <h3 className="text-xl font-bold">Podesi sliku</h3>

              <p className="mt-2 text-sm text-zinc-400">
                Pomeraj sliku gore, dole, levo ili desno i podesi zoom.
              </p>

              <div className="relative mt-5 h-80 w-full overflow-hidden rounded-2xl bg-zinc-950">
                <Cropper
                  image={selectedAvatarImage}
                  crop={crop}
                  zoom={zoom}
                  aspect={1}
                  cropShape="round"
                  showGrid={false}
                  onCropChange={setCrop}
                  onZoomChange={setZoom}
                  onCropComplete={(_, croppedPixels) =>
                    setCroppedAreaPixels(croppedPixels)
                  }
                />
              </div>

              <div className="mt-5">
                <label className="text-sm text-zinc-400">Zoom</label>
                <input
                  type="range"
                  min={1}
                  max={3}
                  step={0.1}
                  value={zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                  className="mt-2 w-full"
                />
              </div>

              <div className="mt-6 flex justify-end gap-3">
                <button
                  onClick={() => {
                    setCropModalOpen(false);
                    revokeAvatarObjectUrl();
                    setSelectedAvatarImage(null);
                  }}
                  className="rounded-xl bg-zinc-800 px-5 py-3 font-semibold transition hover:bg-zinc-700"
                >
                  Otkaži
                </button>

                <button
                  onClick={saveCroppedAvatar}
                  disabled={profileLoading}
                  className="rounded-xl bg-green-700 px-5 py-3 font-semibold transition hover:bg-green-600"
                >
                  {profileLoading ? "Čuvanje..." : "Sačuvaj sliku"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}