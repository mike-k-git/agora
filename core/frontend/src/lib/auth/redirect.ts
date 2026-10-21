import { routes } from "@/lib/routes";

/**
 * Keeps post-login navigation on the current origin.
 *
 * URL parsing is deliberate here: browsers treat protocol-relative URLs and
 * backslashes as authority separators, so checking only for a leading slash is
 * not sufficient.
 */
export function safeLoginRedirect(next: string | null, origin: string): string {
  if (!next) return routes.dashboard;

  try {
    const url = new URL(next, origin);
    if (url.origin !== origin || url.username || url.password) {
      return routes.dashboard;
    }
    const destination = url.pathname + url.search + url.hash;
    if (
      destination.startsWith("//") ||
      new URL(destination, origin).origin !== origin
    ) {
      return routes.dashboard;
    }
    return destination;
  } catch {
    return routes.dashboard;
  }
}
