import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";

import { routes } from "@/lib/routes";
import { isAuthIdentity } from "@/lib/api/types";
import { SESSION_COOKIE, getSessionSecret } from "@/lib/auth/secret";

/** Everything under `(app)` requires a session. */
const PROTECTED_PREFIXES = [
  routes.dashboard,
  routes.motions,
  routes.bylaws,
  routes.proposals,
  routes.residents,
  routes.chat,
  routes.search,
  routes.notifications,
  routes.settings,
];

/**
 * Paths that only mean something in the administrator panel. The resident
 * directory is here because it lists who owns and rents every unit, which is
 * administrative rather than neighbourly information.
 */
const ADMIN_PANEL_PATHS = [routes.residents, routes.motionsNew];

/** Signed-in users have no reason to see these. */
const AUTH_PAGES: string[] = [routes.login, routes.register];

/** `/admin` used to be a page; it is a panel now. Keep old links working. */
const RETIRED_ADMIN_PATH = "/admin";

function startsWithPath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

async function readSession(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, getSessionSecret());
    return isAuthIdentity(payload) ? payload : null;
  } catch {
    return null;
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const session = await readSession(request);

  if (session && AUTH_PAGES.includes(pathname)) {
    return NextResponse.redirect(new URL(routes.dashboard, request.url));
  }

  if (startsWithPath(pathname, RETIRED_ADMIN_PATH)) {
    return NextResponse.redirect(new URL(routes.dashboard, request.url));
  }

  const isProtected = PROTECTED_PREFIXES.some((p) => startsWithPath(pathname, p));
  if (!isProtected) {
    return NextResponse.next();
  }

  if (!session) {
    const loginUrl = new URL(routes.login, request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Asking about the panel is enough, and asking about it is also stricter than
  // asking about rights. `isAuthIdentity` refuses a session whose panel the
  // account cannot use, or whose active building is not selectable inside that
  // panel — so `panel === "admin"` already implies administrator rights over
  // whatever the session is scoped to. Switching to a building where the viewer
  // is an ordinary resident is impossible without leaving the panel first.
  const isAdminPanelPath = ADMIN_PANEL_PATHS.some((p) => startsWithPath(pathname, p));
  if (isAdminPanelPath && session.panel !== "admin") {
    return NextResponse.redirect(new URL(routes.dashboard, request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/login",
    "/register",
    "/dashboard/:path*",
    "/motions/:path*",
    "/bylaws/:path*",
    "/proposals/:path*",
    "/residents/:path*",
    "/chat/:path*",
    "/search/:path*",
    "/notifications/:path*",
    "/settings/:path*",
    "/admin/:path*",
  ],
};
