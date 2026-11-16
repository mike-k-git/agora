import "server-only";

import { cookies, headers } from "next/headers";
import { cache } from "react";

import { dictionaryFor } from "@/lib/i18n/dictionaries";
import type { Dictionary } from "@/lib/i18n/en";
import { isLocale, LOCALE_COOKIE, resolveLocale, type Locale } from "@/lib/i18n/locales";
import { translateServerMessage } from "@/lib/i18n/server-messages";

/** The language of this request. Read once per render. */
export const getLocale = cache(async (): Promise<Locale> => {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  return resolveLocale({
    saved: cookieStore.get(LOCALE_COOKIE)?.value,
    acceptLanguage: headerStore.get("accept-language"),
  });
});

/** The language the person chose, or null while the browser decides. */
export const getSavedLocale = cache(async (): Promise<Locale | null> => {
  const saved = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(saved) ? saved : null;
});

/** The dictionary of this request, for server components, routes and actions. */
export async function getT(): Promise<Dictionary> {
  return dictionaryFor(await getLocale());
}

/** A sentence from the server or from Core, in the language of this request. */
export async function translatedForRequest(message: string): Promise<string> {
  return translateServerMessage(message, await getLocale());
}
