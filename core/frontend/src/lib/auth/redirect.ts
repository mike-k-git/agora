import { routes } from "@/lib/routes";

/**
 * Keeps post-login navigation on the current origin.
 *
 * URL parsing is deliberate here: browsers treat protocol-relative URLs and
 * backslashes as authority separators, so checking only for a leading slash is
 * not sufficient.
 */
/**
 * `next` with the fragment of the sign-in page's own address, when it has none.
 *
 * An invitation link keeps its token in the fragment (#364). The proxy sends a
 * signed-out visitor from `/join#invite=…` to `/login?next=%2Fjoin`: the server
 * never saw the fragment, so `next` cannot hold it, and the browser carries it
 * over to the sign-in page. This puts it back for the way on.
 */
export function withFragment(next: string | null, hash: string): string | null {
  if (!next || !hash.startsWith("#") || hash.length < 2 || next.includes("#")) return next;
  return next + hash;
}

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
