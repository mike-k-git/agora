import type {
  AccountSettings,
  AdminOverview,
  AppNotification,
  AuthIdentity,
  ChatAnswer,
  ClauseDetail,
  ClauseSummary,
  CreateMotionInput,
  CreateProposalInput,
  DashboardSummary,
  MotionDetail,
  MotionSummary,
  Proposal,
  Reaction,
  SearchResult,
  UnitDetail,
  UnitSummary,
  VoteChoice,
} from "@/lib/api/types";

/** Error shape every endpoint returns: `{ detail: string }`. */
export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

/**
 * Single place the base URL is decided. When the real backend lands, point
 * this at it — no call site changes.
 */
const BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
      credentials: "include",
    });
  } catch {
    throw new ApiClientError(0, "Could not reach the server. Check your connection.");
  }

  if (!response.ok) {
    let detail = `Request failed with status ${response.status}.`;
    try {
      const body: unknown = await response.json();
      if (
        typeof body === "object" &&
        body !== null &&
        typeof (body as { detail?: unknown }).detail === "string"
      ) {
        detail = (body as { detail: string }).detail;
      }
    } catch {
      // Response had no JSON body — keep the generic message.
    }
    throw new ApiClientError(response.status, detail);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: "POST", body: JSON.stringify(body) });
}

/* ------------------------------------------------------------------ */
/* Query keys                                                          */
/* ------------------------------------------------------------------ */

export const queryKeys = {
  session: ["session"] as const,
  dashboard: ["dashboard"] as const,
  motions: (scope: "active" | "past") => ["motions", scope] as const,
  motion: (motionId: string) => ["motions", "detail", motionId] as const,
  bylaws: (includeRepealed: boolean) => ["bylaws", { includeRepealed }] as const,
  clause: (clauseId: string) => ["bylaws", "detail", clauseId] as const,
  clauseOptions: ["bylaws", "options"] as const,
  proposals: (status: "open" | "archived") => ["proposals", status] as const,
  proposal: (proposalId: string) => ["proposals", "detail", proposalId] as const,
  residents: ["residents"] as const,
  resident: (unitId: string) => ["residents", "detail", unitId] as const,
  notifications: ["notifications"] as const,
  search: (query: string) => ["search", query] as const,
  adminOverview: ["admin", "overview"] as const,
  settings: ["settings"] as const,
};

/* ------------------------------------------------------------------ */
/* Fetchers — thin, typed wrappers around the endpoints                */
/* ------------------------------------------------------------------ */

export const api = {
  getSession: () => request<AuthIdentity>("/api/session"),

  getDashboard: () => request<DashboardSummary>("/api/dashboard"),

  getMotions: (scope: "active" | "past") =>
    request<MotionSummary[]>(`/api/motions?scope=${scope}`),
  getMotion: (motionId: string) => request<MotionDetail>(`/api/motions/${motionId}`),
  createMotion: (input: CreateMotionInput & { publish: boolean }) =>
    post<MotionSummary>("/api/motions", input),
  vote: (motionId: string, choice: VoteChoice) =>
    post<MotionDetail>(`/api/motions/${motionId}/vote`, { choice }),
  cancelMotion: (motionId: string, reason: string) =>
    post<MotionDetail>(`/api/motions/${motionId}/cancel`, { reason }),
  retrySeal: (motionId: string) => post<MotionDetail>(`/api/motions/${motionId}/seal`, {}),

  getClauses: (includeRepealed: boolean) =>
    request<ClauseSummary[]>(`/api/bylaws?includeRepealed=${includeRepealed}`),
  getClause: (clauseId: string) => request<ClauseDetail>(`/api/bylaws/${clauseId}`),
  getClauseOptions: () =>
    request<{ id: string; label: string }[]>("/api/bylaws/options"),

  getProposals: (status: "open" | "archived") =>
    request<Proposal[]>(`/api/proposals?status=${status}`),
  getProposal: (proposalId: string) => request<Proposal>(`/api/proposals/${proposalId}`),
  createProposal: (input: CreateProposalInput) => post<Proposal>("/api/proposals", input),
  react: (proposalId: string, reaction: Reaction | null) =>
    post<Proposal>(`/api/proposals/${proposalId}/react`, { reaction }),
  archiveProposal: (proposalId: string, reason: string) =>
    post<Proposal>(`/api/proposals/${proposalId}/archive`, { reason }),

  getUnits: () => request<UnitSummary[]>("/api/residents"),
  getUnit: (unitId: string) => request<UnitDetail>(`/api/residents/${unitId}`),

  getNotifications: () => request<AppNotification[]>("/api/notifications"),
  markNotificationsRead: (notificationId: string | null) =>
    post<AppNotification[]>("/api/notifications", { notificationId }),

  search: (query: string) =>
    request<SearchResult[]>(`/api/search?q=${encodeURIComponent(query)}`),

  getAdminOverview: () => request<AdminOverview>("/api/admin/overview"),

  getSettings: () => request<AccountSettings>("/api/settings"),
  updateProfile: (name: string) =>
    request<AccountSettings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),

  ask: (question: string) => post<ChatAnswer>("/api/chat", { question }),
};
