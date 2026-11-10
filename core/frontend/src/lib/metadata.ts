import "server-only";

import type { Metadata } from "next";
import { headers } from "next/headers";

import { getT } from "@/lib/i18n/server";

/**
 * The address the browser used. Absolute URLs in metadata, the sitemap and
 * robots.txt start from it.
 *
 * Nginx sets `X-Forwarded-Host` and `X-Forwarded-Proto` and overwrites what a client
 * sends, and it answers only for the hosts it serves. Without nginx, as in
 * `npm run dev`, `Host` is the address, and Next fills in the scheme.
 */
export async function siteOrigin(): Promise<string> {
  const list = await headers();
  const first = (name: string) => list.get(name)?.split(",")[0]?.trim() || undefined;
  const host = first("x-forwarded-host") ?? first("host") ?? "localhost:3000";
  const scheme = first("x-forwarded-proto") ?? "http";
  return `${scheme}://${host}`;
}

/**
 * Open Graph data for a public page, in the language of the request.
 *
 * Next merges metadata shallowly: a page that sets `openGraph` replaces all of the
 * layout's. So every page gets the whole set from here. Without a path there is no
 * `og:url`: the layout's default is for pages that are not public.
 */
export async function openGraph(page: { path?: string; title?: string; description?: string } = {}) {
  const t = await getT();
  return {
    type: "website",
    siteName: t.common.appName,
    title: page.title ?? t.common.appName,
    description: page.description ?? t.meta.description,
    locale: t.meta.intl.replace("-", "_"),
    url: page.path,
  } satisfies Metadata["openGraph"];
}
