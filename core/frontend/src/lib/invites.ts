import { routes } from "@/lib/routes";

/** Builds the one-time invitation link shown to an administrator. */
export function claimUrl(token: string): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}${routes.join}?invite=${encodeURIComponent(token)}`;
}
