/**
 * Which languages exist, and which one a request gets.
 *
 * Plain functions with no framework in them, so the order is tested on its own and
 * the browser and the server read the same rules.
 */
export const SUPPORTED_LOCALES = ["en", "de", "ru"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

/** Holds a choice from the language switcher. Absent means "follow the browser". */
export const LOCALE_COOKIE = "locale";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * The best language we have from an `Accept-Language` header: highest weight first,
 * and `de-AT` counts as `de`. Anything we do not have is skipped.
 */
export function matchAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;

  const ranked = header
    .split(",")
    .map((part, position) => {
      const [tag, ...params] = part.trim().split(";");
      const weight = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const quality = weight === undefined ? 1 : Number(weight.slice(2));
      return { tag: tag.trim().toLowerCase(), quality, position };
    })
    .filter(({ tag, quality }) => tag !== "" && quality > 0)
    .sort((a, b) => b.quality - a.quality || a.position - b.position);

  for (const { tag } of ranked) {
    const language = tag.split("-")[0];
    if (isLocale(language)) return language;
  }
  return null;
}

/**
 * The language of one request: what the user saved, then their browser, then English.
 * A saved value is honoured only if that language still exists.
 *
 * `saved` is the choice from the switcher, kept in a cookie because Core has no field
 * for it. When the account gets one, it goes first here.
 */
export function resolveLocale(input: {
  saved: string | null | undefined;
  acceptLanguage: string | null | undefined;
}): Locale {
  if (isLocale(input.saved)) return input.saved;
  return matchAcceptLanguage(input.acceptLanguage) ?? DEFAULT_LOCALE;
}
