import { routes } from "@/lib/routes";

/**
 * Sections with no Core endpoint behind them, which exist only in the demo store.
 *
 * Against Core they are hidden rather than left to fail, so nobody meets a screen
 * that cannot work and the console stays clean. When Core serves one of them, delete
 * its line here and the section is back everywhere, with no other change.
 */
const DEMO_ONLY_PATHS: readonly string[] = [
  routes.bylaws,
  routes.proposals,
  routes.chat,
  routes.notifications,
  routes.search,
];

export function isDemoOnlyPath(pathname: string): boolean {
  return DEMO_ONLY_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
}
