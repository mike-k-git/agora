"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";

import { dictionaryFor } from "@/lib/i18n/dictionaries";
import type { Dictionary } from "@/lib/i18n/en";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/locales";

type LanguageState = {
  /** The language this request got. */
  locale: Locale;
  /** The one the person chose, or null while the browser decides. */
  saved: Locale | null;
};

const LocaleContext = createContext<LanguageState>({ locale: DEFAULT_LOCALE, saved: null });

/** Set once, in the root layout, from what the server chose for this request. */
export function I18nProvider({
  locale,
  saved,
  children,
}: LanguageState & { children: ReactNode }) {
  const value = useMemo(() => ({ locale, saved }), [locale, saved]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): Locale {
  return useContext(LocaleContext).locale;
}

export function useSavedLocale(): Locale | null {
  return useContext(LocaleContext).saved;
}

/** The dictionary of the current language, for a client component. */
export function useT(): Dictionary {
  return dictionaryFor(useLocale());
}
