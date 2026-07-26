"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, LogOut, Menu, Search, Settings, User } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import { logout } from "@/lib/auth/actions";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

function useUnreadCount(): number {
  const { data } = useQuery({
    queryKey: queryKeys.notifications,
    queryFn: api.getNotifications,
  });
  return data?.filter((n) => !n.read).length ?? 0;
}

function unitLabel(unit: string | null, isAdmin: boolean): string {
  if (isAdmin) return t.dashboard.identityAdmin;
  return unit ? `${t.residents.unit} ${unit}` : t.dashboard.identityNoUnit;
}

export function AppHeader({ onOpenNav }: { onOpenNav: () => void }) {
  const { session } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const unreadCount = useUnreadCount();

  function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed.length < 2) return;
    router.push(`${routes.search}?q=${encodeURIComponent(trimmed)}`);
  }

  async function onSignOut() {
    await logout();
    queryClient.clear();
    router.replace(routes.login);
    router.refresh();
  }

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background/85 px-3 backdrop-blur sm:px-4">
      <Button
        variant="ghost"
        size="icon"
        className="lg:hidden"
        onClick={onOpenNav}
        aria-label={t.nav.openMenu}
      >
        <Menu className="size-4" aria-hidden />
      </Button>

      <form onSubmit={onSearch} role="search" className="relative min-w-0 flex-1 sm:max-w-md">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t.nav.searchPlaceholder}
          aria-label={t.nav.searchPlaceholder}
          className="h-8 w-full rounded-lg border border-input bg-card pr-3 pl-8 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        />
      </form>

      <div className="ml-auto flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          render={<Link href={routes.notifications} />}
          aria-label={
            unreadCount > 0
              ? `${t.nav.openNotifications} (${unreadCount})`
              : t.nav.openNotifications
          }
          className="relative"
        >
          <Bell className="size-4" aria-hidden />
          {unreadCount > 0 ? (
            <span
              aria-hidden
              className="absolute top-1 right-1 grid size-4 place-items-center rounded-full bg-primary text-[10px] leading-none font-semibold text-primary-foreground"
            >
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          ) : null}
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="ghost" size="icon" aria-label={t.nav.openMenu}>
                <User className="size-4" aria-hidden />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-56">
            {/* `DropdownMenuLabel` renders Base UI's GroupLabel, which throws
                unless it sits inside a group. */}
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-foreground">
                <span className="block truncate text-sm font-medium">{session.name}</span>
                <span className="block truncate text-xs font-normal text-muted-foreground">
                  {unitLabel(session.unit, session.isAdmin)}
                </span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem render={<Link href={routes.settings} />}>
              <Settings aria-hidden />
              {t.nav.settings}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onSignOut}>
              <LogOut aria-hidden />
              {t.nav.signOut}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
