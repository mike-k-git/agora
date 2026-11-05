import { de } from "@/lib/i18n/de";
import { en, type Dictionary } from "@/lib/i18n/en";
import type { Locale } from "@/lib/i18n/locales";
import { ru } from "@/lib/i18n/ru";

const DICTIONARIES: Record<Locale, Dictionary> = { en, de, ru };

export function dictionaryFor(locale: Locale): Dictionary {
  return DICTIONARIES[locale];
}
