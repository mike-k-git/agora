import * as actions from "@/lib/auth/actions";
import { safe } from "@/lib/auth/safe-action";
import { browserT } from "@/lib/i18n/browser";

/**
 * The Server Actions as the browser should call them: a refusal instead of a
 * throw when nginx answers 429 or the request does not get through (see
 * `safe`). Wrapped here once rather than at each call site, so a new screen
 * cannot forget it; the lint rule in `eslint.config.mjs` keeps screens
 * importing from this module.
 */
const refused = (): actions.ActionResult => ({
  ok: false,
  message: browserT().auth.requestFailed,
});

export type { ActionResult } from "@/lib/auth/actions";

export const login = safe(actions.login, refused);
export const register = safe(actions.register, refused);
export const logout = safe(actions.logout, refused);
// A refused call may still have run (see `safe`), so this one does not say "failed".
export const eraseAccount = safe(actions.eraseAccount, () => ({
  ok: false,
  message: browserT().settings.deleteOutcomeUnknown,
}));
export const claimInvite = safe(actions.claimInvite, refused);
export const requestOrganization = safe(actions.requestOrganization, () => ({
  ok: false as const,
  message: browserT().auth.requestFailed,
}));
export const listOrganizationRequests = safe(actions.listOrganizationRequests, () => ({
  ok: false as const,
  message: browserT().auth.requestFailed,
}));
export const withdrawOrganizationRequest = safe(
  actions.withdrawOrganizationRequest,
  refused,
);
export const setActiveOrganization = safe(actions.setActiveOrganization, refused);
export const setActiveUnit = safe(actions.setActiveUnit, refused);
export const setPanel = safe(actions.setPanel, refused);
export const setLanguage = safe(actions.setLanguage, refused);
export const refreshAccess = safe(actions.refreshAccess, () => ({
  ok: false,
  changed: false,
  scopeChanged: false,
  message: browserT().auth.requestFailed,
}));
