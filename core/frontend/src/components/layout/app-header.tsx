"use client";

import { Suspense, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Bell,
  DoorOpen,
  LogOut,
  Menu,
  Search,
  Settings,
  User,
  X,
} from "lucide-react";

import { useNotificationReads } from "@/components/notifications/use-notification-reads";
import { usePanelSwitch } from "@/components/sidebar/panel-switch";
import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import { logout } from "@/lib/auth/client-actions";
import { browserStorage, forgetAllBallots } from "@/lib/ballot-memory";
import { routes } from "@/lib/routes";
import { MIN_QUERY_LENGTH } from "@/lib/search";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/provider";

/** Unread on the first page, less what this browser opened and has not sent yet. */
function useUnreadCount(): number {
  const reads = useNotificationReads();
  const { data } = useQuery({
    queryKey: queryKeys.notificationBell,
    queryFn: () => api.getNotifications(),
  });
  return data?.items.filter((n) => !n.read && !reads.pending.has(n.id)).length ?? 0;
}

/**
 * The only search field in the product. It sits in the header because search is
 * reachable from every screen — which is also why the results page carries no
 * field of its own: a second one would just be this one, drawn twice.
 */
function HeaderSearch() {
  const t = useT();
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const searchParams = useSearchParams();
  const query = (searchParams.get("q") ?? "").trim();
  const [draft, setDraft] = useState(query);
  const [lastQuery, setLastQuery] = useState(query);

  // The URL says what is being searched, so the field follows it: a shared link
  // arrives with its query in the box, and leaving the results clears it rather
  // than leaving text that no longer describes anything on screen.
  if (lastQuery !== query) {
    setLastQuery(query);
    setDraft(query);
  }

  const ready = draft.trim().length >= MIN_QUERY_LENGTH;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) return;
    router.push(`${routes.search}?q=${encodeURIComponent(draft.trim())}`);
  }

  return (
    <form onSubmit={onSubmit} role="search" className="relative">
      <Search
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        ref={inputRef}
        type="search"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={t.nav.searchPlaceholder}
        aria-label={t.nav.searchPlaceholder}
        // Taller than a form input and sitting on the card colour, because it
        // is furniture in the header rather than a field being filled in. The
        // border, focus ring and placeholder come from `Input` so this cannot
        // drift away from every other text field.
        //
        // The native clear affordance is dropped rather than styled: WebKit
        // places it against the border edge, ignoring the padding, so it never
        // lines up with anything else in the header. Ours is below.
        className={cn(
          "h-9 bg-card pl-8 text-sm dark:bg-card [&::-webkit-search-cancel-button]:hidden",
          draft ? "pr-9" : "pr-3",
        )}
      />

      {draft ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t.nav.clearSearch}
          // The button disappears with the text that justified it, so focus
          // has to be handed somewhere; the field it just emptied is the only
          // sensible place — otherwise it falls to the document.
          onClick={() => {
            setDraft("");
            inputRef.current?.focus();
          }}
          className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      ) : null}
    </form>
  );
}

export function AppHeader({ onOpenNav }: { onOpenNav: () => void }) {
  const t = useT();
  const { session, demoData } = useAuth();
  const panelSwitch = usePanelSwitch();
  const router = useRouter();
  const queryClient = useQueryClient();
  const unreadCount = useUnreadCount();

  async function onSignOut() {
    // How this account voted must not outlive the attempt to leave, on a shared
    // computer, even when the sign-out itself fails.
    forgetAllBallots(browserStorage());
    const result = await logout();
    // Refused or failed: stay. After nginx's 429 the user is surely still
    // signed in; after a lost response, logout may already have revoked the
    // session in Core, so staying is a best guess.
    if (!result.ok) return;
    queryClient.clear();
    router.replace(routes.home);
    router.refresh();
  }

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background/85 px-3 backdrop-blur sm:px-4">
      <Button
        variant="ghost"
        size="icon"
        className="shrink-0 lg:hidden"
        onClick={onOpenNav}
        aria-label={t.nav.openMenu}
      >
        <Menu className="size-4" aria-hidden />
      </Button>

      {/* Auto margins on both sides put the field near the middle of the
          content column, roughly over the results it leads to, instead of
          against the edge. `useSearchParams` needs the boundary. */}
      <div className="mx-auto w-full max-w-md min-w-0">
        {demoData ? (
          <Suspense fallback={<Skeleton className="h-9 w-full rounded-lg" />}>
            <HeaderSearch />
          </Suspense>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <LanguageSwitcher compact />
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
              {/* Just who is signed in. Which panel and which building are
                  already stated by the sidebar and the switcher above it;
                  repeating them here made the name hard to read. */}
              <DropdownMenuLabel className="text-foreground">
                {/* Core serves no name yet, and a blank line where a person's
                    name belongs reads as a broken menu. The email identifies
                    them just as well until it does. */}
                <span className="block truncate text-sm font-medium">
                  {session.name ?? session.email}
                </span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {/* The same switch as in the sidebar. It lives here too because
                this menu is where people look for "who am I right now". */}
            {panelSwitch.available ? (
              <DropdownMenuItem
                disabled={panelSwitch.pending}
                onClick={() => panelSwitch.switchTo()}
              >
                <ArrowLeftRight aria-hidden />
                {panelSwitch.pending ? t.panel.switching : panelSwitch.label}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem render={<Link href={routes.settings} />}>
              <Settings aria-hidden />
              {t.settings.title}
            </DropdownMenuItem>
            {/* An invitation can arrive as a bare code, by mail or by message,
                and the welcome page that takes one is shown only to an account
                with no building yet. `/join` takes it from anyone signed in. */}
            <DropdownMenuItem render={<Link href={routes.join} />}>
              <DoorOpen aria-hidden />
              {t.nav.joinBuilding}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <ThemeToggle />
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
