import { browserT } from "@/lib/i18n/browser";
import { fill } from "@/lib/i18n";
import type { BallotCastBody } from "@/lib/schemas/ballot";
import type { OrganizationDeletionResult } from "@/lib/schemas/organization-settings";
import type { ProfilePatch } from "@/lib/schemas/settings";
import type {
  CoreMotionCreateBody,
  CoreMotionPatchBody,
  MotionPageView,
  MotionScope,
  MotionView,
} from "@/lib/schemas/motion-draft";
import type { CoreResult, ReceiptUnits } from "@/lib/schemas/motion-result";
import type {
  EstateSummary,
  AccountSettings,
  NotificationPage,
  AuthIdentity,
  ChatAnswer,
  ClauseDetail,
  ClauseSummary,
  ResidentAdded,
  CreateProposalInput,
  CreateUnitInput,
  DashboardSummary,
  MotionDetail,
  Proposal,
  Reaction,
  ResidentRole,
  SearchResult,
  UnitDetail,
  UnitSummary,
  MotionStatus,
} from "@/lib/api/types";

/** How the browser hands the BFF a list cursor. See `getMotionPage`. */
export const MOTION_CURSOR_HEADER = "X-Motion-Cursor";

/** Error shape every endpoint returns: `{ detail: string }`. */
export class ApiClientError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "ApiClientError";
  }
}

/**
 * Requests are always same-origin. The backend, when it lands, is reached
 * through the Route Handlers in `src/app/api/**` acting as a proxy — see
 * `src/lib/api/upstream.ts`. That keeps the session in a first-party httpOnly
 * cookie and means no call site here ever changes.
 */
const BASE_URL = "";

/**
 * Pulls the error message out of a response body.
 *
 * Handlers in this app always send `{ detail: string }`. The proxy normalises
 * the backend's `422` bodies — FastAPI sends `detail` as an array there — but
 * the array case is handled here too so a direct backend response, or a future
 * handler that forgets to normalise, still produces something readable instead
 * of a bare status line.
 */
function errorDetail(body: unknown, status: number): string {
  // Only the web application firewall refuses without a body of ours: a 403 that
  // is not JSON came from it, and "status 403" tells nobody what to change.
  const t = browserT();
  const fallback =
    status === 403
      ? t.errors.blockedByFilter
      : fill(t.errors.requestFailedStatus, { status });
  if (typeof body !== "object" || body === null || !("detail" in body)) return fallback;

  const detail = (body as { detail: unknown }).detail;
  if (typeof detail === "string") return detail;

  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0] as { loc?: unknown; msg?: unknown };
    const field = Array.isArray(first.loc)
      ? first.loc.filter((part) => part !== "body").join(".")
      : "";
    const message = typeof first.msg === "string" ? first.msg : "is invalid";
    return field ? `${field}: ${message}` : message;
  }

  return fallback;
}

async function refusal(response: Response): Promise<ApiClientError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Response had no JSON body — errorDetail falls back to the status line.
  }
  return new ApiClientError(response.status, errorDetail(body, response.status));
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
      credentials: "include",
    });
  } catch {
    throw new ApiClientError(0, browserT().errors.unreachable);
  }

  if (!response.ok) throw await refusal(response);

  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch {
    // The status said yes and the body did not arrive. Whether that matters is the
    // caller's to decide, so it stays a typed failure that keeps the status.
    throw new ApiClientError(response.status, browserT().errors.unreadableResponse);
  }
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: "POST", body: JSON.stringify(body) });
}

/** A POST whose answer is a file to save. Refusals read as they do in `request`. */
async function postForFile(path: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, { method: "POST", credentials: "include" });
  } catch {
    throw new ApiClientError(0, browserT().errors.unreachable);
  }
  if (!response.ok) throw await refusal(response);
  try {
    return await response.blob();
  } catch {
    throw new ApiClientError(response.status, browserT().errors.unreadableResponse);
  }
}

/* ------------------------------------------------------------------ */
/* Query keys                                                          */
/* ------------------------------------------------------------------ */

export const queryKeys = {
  dashboard: ["dashboard"] as const,
  estate: ["estate"] as const,
  motions: (orgId: string, scope: MotionScope) => ["motions", orgId, scope] as const,
  motion: (motionId: string) => ["motions", "detail", motionId] as const,
  motionShowroom: (motionId: string) => ["motions", "showroom", motionId] as const,
  motionResult: (motionId: string, status: MotionStatus) => ["motions", "result", motionId, status] as const,
  receiptUnits: (motionId: string) => ["motions", "receipt-units", motionId] as const,
  bylaws: (includeRepealed: boolean) => ["bylaws", { includeRepealed }] as const,
  clause: (clauseId: string) => ["bylaws", "detail", clauseId] as const,
  clauseOptions: (orgId: string) => ["bylaws", "options", orgId] as const,
  proposals: (status: "open" | "archived") => ["proposals", status] as const,
  proposal: (proposalId: string) => ["proposals", "detail", proposalId] as const,
  units: ["units"] as const,
  unit: (unitId: string) => ["units", "detail", unitId] as const,
  /** The prefix of both below, so one invalidation reaches the bell and the list. */
  notifications: ["notifications"] as const,
  notificationPages: ["notifications", "pages"] as const,
  notificationBell: ["notifications", "bell"] as const,
  search: (query: string) => ["search", query] as const,
  settings: ["settings"] as const,
};

/* ------------------------------------------------------------------ */
/* Fetchers — thin, typed wrappers around the endpoints                */
/* ------------------------------------------------------------------ */

export const api = {
  getSession: () => request<AuthIdentity>("/api/session"),

  getDashboard: () => request<DashboardSummary>("/api/dashboard"),
  getEstate: () => request<EstateSummary[]>("/api/estate"),
  updateBuilding: (input: { orgId: string; name?: string; address?: string | null }) =>
    request<EstateSummary>("/api/estate", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),

  deleteOrganization: (orgId: string) =>
    request<OrganizationDeletionResult>(`/api/organizations/${orgId}`, {
      method: "DELETE",
    }),

  getMotionPage: (query: { organizationId: string; scope: MotionScope; cursor?: string }) =>
    request<MotionPageView>(
      `/api/motions?${new URLSearchParams({
        organizationId: query.organizationId,
        scope: query.scope,
      })}`,
      // In a header, because a URL ends up in access logs and this cursor carries
      // the account's id.
      query.cursor === undefined ? undefined : { headers: { [MOTION_CURSOR_HEADER]: query.cursor } },
    ),
  getMotion: (motionId: string) => request<MotionView>(`/api/motions/${motionId}`),
  getMotionShowroom: (motionId: string) =>
    request<MotionDetail>(`/api/motions/${motionId}/showroom`),
  getMotionResult: (motionId: string) =>
    request<CoreResult>(`/api/motions/${encodeURIComponent(motionId)}/result`),
  getReceiptUnits: (motionId: string) =>
    request<ReceiptUnits>(`/api/motions/${encodeURIComponent(motionId)}/receipt-units`),
  getReceipt: (motionId: string, unitId: string) =>
    request<unknown>(`/api/motions/${encodeURIComponent(motionId)}/receipt/${encodeURIComponent(unitId)}`),
  createMotionDraft: (body: CoreMotionCreateBody) => post<MotionView>("/api/motions", body),
  saveMotionDraft: (motionId: string, body: CoreMotionPatchBody) =>
    request<MotionView>(`/api/motions/${motionId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  publishMotion: (motionId: string) =>
    post<MotionView>(`/api/motions/${motionId}/publish`, {}),
  castBallot: (motionId: string, body: BallotCastBody) =>
    post<unknown>(`/api/motions/${encodeURIComponent(motionId)}/ballots`, body),
  openBallotPass: (motionId: string) =>
    post<{ expiresIn: number }>(`/api/motions/${encodeURIComponent(motionId)}/ballots/pass`, {}),
  withdrawBallot: (motionId: string, unitId: string) =>
    post<unknown>(`/api/motions/${encodeURIComponent(motionId)}/ballots/withdrawal`, { unitId }),
  cancelMotion: (motionId: string, reason: string) =>
    post<MotionDetail>(`/api/motions/${motionId}/cancel`, { reason }),
  sealMotion: (motionId: string) => post<MotionDetail>(`/api/motions/${motionId}/seal`, {}),

  getClauses: (includeRepealed: boolean) =>
    request<ClauseSummary[]>(`/api/bylaws?includeRepealed=${includeRepealed}`),
  getClause: (clauseId: string) => request<ClauseDetail>(`/api/bylaws/${clauseId}`),
  getClauseOptions: (orgId: string) =>
    request<{ id: string; label: string }[]>(
      `/api/bylaws/options?orgId=${encodeURIComponent(orgId)}`,
    ),

  getProposals: (status: "open" | "archived") =>
    request<Proposal[]>(`/api/proposals?status=${status}`),
  getProposal: (proposalId: string) => request<Proposal>(`/api/proposals/${proposalId}`),
  createProposal: (input: CreateProposalInput) => post<Proposal>("/api/proposals", input),
  react: (proposalId: string, reaction: Reaction | null) =>
    post<Proposal>(`/api/proposals/${proposalId}/react`, { reaction }),
  archiveProposal: (proposalId: string, reason: string) =>
    post<Proposal>(`/api/proposals/${proposalId}/archive`, { reason }),

  getUnits: () => request<UnitSummary[]>("/api/units"),
  createUnit: (input: CreateUnitInput) =>
    post<UnitSummary>("/api/units", input),
  getUnit: (unitId: string) => request<UnitDetail>(`/api/units/${unitId}`),
  deleteUnit: (unitId: string) =>
    request<{ id: string }>(`/api/units/${unitId}`, { method: "DELETE" }),
  addResident: (unitId: string, role: ResidentRole, email: string) =>
    post<ResidentAdded>(`/api/units/${unitId}`, { email, role }),
  revokeInvite: (unitId: string, inviteId: string) =>
    request<UnitDetail>(`/api/units/${unitId}/invites/${inviteId}`, {
      method: "DELETE",
    }),
  endMembership: (unitId: string, membershipId: string) =>
    request<UnitDetail>(`/api/units/${unitId}/memberships/${membershipId}`, {
      method: "DELETE",
    }),

  /** The signed-in account's own data, as a JSON file (GDPR). */
  exportAccount: () => postForFile("/api/account/export"),

  getNotifications: (cursor?: string) =>
    request<NotificationPage>(
      cursor ? `/api/notifications?cursor=${encodeURIComponent(cursor)}` : "/api/notifications",
    ),
  /** 1 to 50 ids, marked read together or not at all. */
  markNotificationsRead: (notificationIds: readonly string[]) =>
    post<null>("/api/notifications", { notificationIds }),

  search: (query: string) =>
    request<SearchResult[]>(`/api/search?q=${encodeURIComponent(query)}`),

  getSettings: () => request<AccountSettings>("/api/settings"),
  updateProfile: (patch: ProfilePatch) =>
    request<AccountSettings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  ask: (question: string) => post<ChatAnswer>("/api/chat", { question }),
};
