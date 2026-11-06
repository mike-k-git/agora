/**
 * Whether a write came from this app's own pages.
 *
 * The session is a cookie, so another site could make a browser send one. `SameSite`
 * covers most of that, and every write gets a second check: the browser sets `Origin`
 * itself on every write, and a page cannot forge it. No `Origin` means no browser
 * page of ours, so it is refused too.
 *
 * The whole origin is compared: scheme, host and port. `http://` and `https://` on one
 * host are two different sites.
 *
 * Nginx sets `X-Forwarded-Host` and `X-Forwarded-Proto` from the address the browser
 * used, and overwrites what a client sends. Without nginx, as in `npm run dev`, `Host`
 * and the request's own URL are that address.
 */
export function isSameOriginWrite(request: Request): boolean {
  const { headers } = request;
  const origin = headers.get("origin");
  const host = firstValue(headers.get("x-forwarded-host")) || headers.get("host");
  const scheme =
    firstValue(headers.get("x-forwarded-proto")) || new URL(request.url).protocol.replace(/:$/, "");
  if (!origin || !host) return false;

  try {
    return new URL(origin).origin === new URL(`${scheme}://${host}`).origin;
  } catch {
    return false;
  }
}

/** The first entry of a header that proxies may have turned into a list. */
function firstValue(header: string | null): string | undefined {
  return header?.split(",")[0]?.trim() || undefined;
}

/** Methods that change nothing. A browser leaves `Origin` off some of them. */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Whether a request to the BFF is a write from somewhere other than our pages. */
export function isCrossSiteWrite(request: Request): boolean {
  return !READ_METHODS.has(request.method.toUpperCase()) && !isSameOriginWrite(request);
}
