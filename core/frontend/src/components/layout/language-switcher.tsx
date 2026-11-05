"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Languages } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { setLanguage } from "@/lib/auth/client-actions";
import { dictionaryFor } from "@/lib/i18n/dictionaries";
import { isLocale, SUPPORTED_LOCALES } from "@/lib/i18n/locales";
import { useSavedLocale, useT } from "@/lib/i18n/provider";

const AUTOMATIC = "automatic";

/**
 * One switcher for the header, the footer and the settings page. A choice is saved on
 * the server, because the server renders the page in that language; "Automatic" forgets
 * it. Each language is named in itself, so someone lost in the wrong one can find theirs.
 */
export function LanguageSwitcher({
  compact = false,
  bordered = false,
}: {
  /** The icon only, for the header. */
  compact?: boolean;
  bordered?: boolean;
}) {
  const t = useT();
  const saved = useSavedLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function choose(value: string) {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const result = await setLanguage(isLocale(value) ? value : null);
      if (result.ok) router.refresh();
      else setError(result.message);
    });
  }

  return (
    <div className="relative">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant={bordered ? "outline" : "ghost"}
              size={compact ? "icon" : "sm"}
              // Not `disabled`: the closing menu hands focus back to this button.
              aria-busy={pending}
              aria-label={t.language.switch}
              className={compact || bordered ? undefined : "h-auto px-1 py-0.5 text-xs font-normal"}
            >
              <Languages aria-hidden />
              {compact ? null : t.meta.languageName}
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t.language.label}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={saved ?? AUTOMATIC} onValueChange={choose}>
              <DropdownMenuRadioItem value={AUTOMATIC} closeOnClick>
                {t.language.automatic}
              </DropdownMenuRadioItem>
              {SUPPORTED_LOCALES.map((option) => (
                <DropdownMenuRadioItem key={option} value={option} lang={option} closeOnClick>
                  {dictionaryFor(option).meta.languageName}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {error ? (
        <p
          role="alert"
          className="absolute top-full right-0 z-40 mt-1 w-56 rounded-lg border border-border bg-card p-2 text-xs text-destructive shadow-md"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
