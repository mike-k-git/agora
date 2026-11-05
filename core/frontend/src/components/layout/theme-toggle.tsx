"use client";

import { useTheme } from "next-themes";
import { Monitor, Moon, Sun } from "lucide-react";

import {
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

const themeOptions = (t: Dictionary) => [
  { value: "light", label: t.nav.themeLight, icon: Sun },
  { value: "dark", label: t.nav.themeDark, icon: Moon },
  { value: "system", label: t.nav.themeSystem, icon: Monitor },
];

/**
 * The theme was already wired — `ThemeProvider` in the root layout, `.dark`
 * variants throughout — with no way for anyone to reach it. This is that way.
 *
 * `theme` is undefined on the server and on the first client render, because
 * the stored preference only exists in the browser. Falling back to "system"
 * rather than reading `resolvedTheme` keeps the markup identical on both sides:
 * the selection may be momentarily wrong, which is invisible, instead of the
 * markup mismatching, which is a hydration error.
 */
export function ThemeToggle() {
  const t = useT();
  const { theme, setTheme } = useTheme();

  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{t.nav.theme}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
        {themeOptions(t).map(({ value, label, icon: Icon }) => (
          <DropdownMenuRadioItem key={value} value={value}>
            <Icon aria-hidden />
            {label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  );
}
