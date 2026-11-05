import { dictionaryFor } from "@/lib/i18n/dictionaries";
import type { Dictionary } from "@/lib/i18n/en";
import { DEFAULT_LOCALE, isLocale } from "@/lib/i18n/locales";

/**
 * The dictionary for code that runs outside a render: a fetch failing, an action
 * throwing. Those cannot call a hook, and one browser tab has one language, which the
 * root layout has already written on `<html lang>`.
 */
export function browserT(): Dictionary {
  const lang = typeof document === "undefined" ? DEFAULT_LOCALE : document.documentElement.lang;
  return dictionaryFor(isLocale(lang) ? lang : DEFAULT_LOCALE);
}
