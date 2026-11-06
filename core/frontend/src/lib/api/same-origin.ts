/**
 * Whether a write came from this app's own pages.
 *
 * The session is a cookie, so another site could make a browser send one. `SameSite`
 * covers most of that, and every write gets a second check: the browser sets `Origin`
 * itself on every write, and a page cannot forge it. No `Origin` means no browser
 * page of ours, so it is refused too.
 *
 * Nginx sets `X-Forwarded-Host` from the address the browser used, and overwrites what
 * a client sends. Without nginx, as in `npm run dev`, `Host` is that address.
 */
export function isSameOriginWrite(headers: Headers): boolean {
  const origin = headers.get("origin");
  const host = headers.get("x-forwarded-host")?.split(",")[0]?.trim() || headers.get("host");
  if (!origin || !host) return false;

  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Methods that change nothing. A browser leaves `Origin` off some of them. */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Whether a request to the BFF is a write from somewhere other than our pages. */
export function isCrossSiteWrite(method: string, headers: Headers): boolean {
  return !READ_METHODS.has(method.toUpperCase()) && !isSameOriginWrite(headers);
}
