import { routes } from "@/lib/routes";

/**
 * Builds the one-time invitation link shown to an administrator.
 *
 * The token rides in the fragment, not in the query (#364). A browser never
 * sends a fragment to a server, so the token stays out of the access log, the
 * WAF's records and every proxy on the way. It is a credential until claimed.
 */
export function claimUrl(token: string): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}${routes.join}#invite=${encodeURIComponent(token)}`;
}

/** The token of an invitation link, read from `location.hash`, or null. */
export function inviteFromHash(hash: string): string | null {
  if (!hash.startsWith("#")) return null;
  try {
    return new URLSearchParams(hash.slice(1)).get("invite") || null;
  } catch {
    return null;
  }
}
