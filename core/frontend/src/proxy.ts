import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";

import { isDemoOnlyPath } from "@/lib/demo-only";
import { routes } from "@/lib/routes";
import { isCrossSiteWrite } from "@/lib/api/same-origin";
import { hasBuilding, isAuthIdentity } from "@/lib/api/types";
import { SESSION_COOKIE, getSessionSecret } from "@/lib/auth/secret";
import { dictionaryFor } from "@/lib/i18n/dictionaries";
import { LOCALE_COOKIE, resolveLocale } from "@/lib/i18n/locales";

/** Everything under `(app)` requires a session. */
const PROTECTED_PREFIXES = [
  routes.dashboard,
  routes.motions,
  routes.bylaws,
  routes.proposals,
  routes.units,
  routes.chat,
  routes.search,
  routes.notifications,
  routes.settings,
  routes.organizationSettings,
];

/**
 * Paths that only mean something in the administrator panel. The resident
 * directory is here because it lists who owns and rents every unit, which is
 * administrative rather than neighbourly information.
 */
const ADMIN_PANEL_PATHS = [
  routes.units,
  routes.motionsNew,
  routes.organizationSettings,
];

/** Signed-in users have no reason to see these. */
const AUTH_PAGES: string[] = [routes.login, routes.register];

/** `/admin` used to be a page; it is a panel now. Keep old links working. */
const RETIRED_ADMIN_PATH = "/admin";

/** The BFF. Here only its writes are checked; each Route Handler checks the session. */
const API_PREFIX = "/api";

function startsWithPath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** A refusal in the `{ detail }` envelope the client reads, in the viewer's language. */
function refuseCrossSiteWrite(request: NextRequest) {
  const locale = resolveLocale({
    saved: request.cookies.get(LOCALE_COOKIE)?.value,
    acceptLanguage: request.headers.get("accept-language"),
  });
  return NextResponse.json(
    { detail: dictionaryFor(locale).errors.crossSiteWrite },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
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

  // A write to the BFF from another site is refused before anything else, whatever
  // session the browser attached to it. Reads pass on to their Route Handler.
  if (startsWithPath(pathname, API_PREFIX)) {
    return isCrossSiteWrite(request.method, request.headers)
      ? refuseCrossSiteWrite(request)
      : NextResponse.next();
  }

  const session = await readSession(request);

  // Signed in already, so there is nothing to sign in *to* — but where they
  // belong depends on whether they have a building. Sending everyone to the
  // dashboard would bounce a building-less account twice and, if the welcome
  // page ever stopped catching it, into a redirect loop.
  if (session && AUTH_PAGES.includes(pathname)) {
    const destination = hasBuilding(session) ? routes.dashboard : routes.welcome;
    return NextResponse.redirect(new URL(destination, request.url));
  }

  if (startsWithPath(pathname, RETIRED_ADMIN_PATH)) {
    return NextResponse.redirect(new URL(routes.dashboard, request.url));
  }

  if (pathname === routes.join) {
    if (!session) {
      const loginUrl = new URL(routes.login, request.url);
      loginUrl.searchParams.set(
        "next",
        `${pathname}${request.nextUrl.search}`,
      );
      return NextResponse.redirect(loginUrl);
    }

    return NextResponse.next();
  }

  // The welcome page is for accounts that belong to no building yet, and only
  // for them. Anyone with a building has an app to be in, and anyone without a
  // session has nothing to be welcomed to.
  if (pathname === routes.welcome) {
    if (request.nextUrl.searchParams.has("invite")) {
      const joinPath = `${routes.join}${request.nextUrl.search}`;
      if (!session) {
        const loginUrl = new URL(routes.login, request.url);
        loginUrl.searchParams.set("next", joinPath);
        return NextResponse.redirect(loginUrl);
      }
      return NextResponse.redirect(new URL(joinPath, request.url));
    }

    if (!session) return NextResponse.redirect(new URL(routes.login, request.url));
    return hasBuilding(session)
      ? NextResponse.redirect(new URL(routes.dashboard, request.url))
      : NextResponse.next();
  }

  const isProtected = PROTECTED_PREFIXES.some((p) => startsWithPath(pathname, p));
  if (!isProtected) {
    return NextResponse.next();
  }

  if (!session) {
    const loginUrl = new URL(routes.login, request.url);
    loginUrl.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(loginUrl);
  }

  // Signed in, but belonging to nowhere. Every route below this line is scoped
  // to a building, so there is nothing here to render — not an empty list, but
  // no question to ask. Sending them on rather than 404-ing keeps the reason
  // visible: the account is fine, it is waiting to be added to a building.
  if (!hasBuilding(session)) {
    return NextResponse.redirect(new URL(routes.welcome, request.url));
  }

  // Asking about the panel is enough, and asking about it is also stricter than
  // asking about rights. `isAuthIdentity` refuses a session whose panel the
  // account cannot use, or whose active building is not selectable inside that
  // panel — so `panel === "admin"` already implies administrator rights over
  // whatever the session is scoped to. Switching to a building where the viewer
  // is an ordinary resident is impossible without leaving the panel first.
  // A section with no Core behind it, reached by an old link or a typed address.
  // Read here directly: this file cannot import the `server-only` data-mode module.
  if (process.env.USE_MOCK_DATA !== "true" && isDemoOnlyPath(pathname)) {
    return NextResponse.redirect(new URL(routes.dashboard, request.url));
  }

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
    "/units/:path*",
    "/chat/:path*",
    "/search/:path*",
    "/notifications/:path*",
    "/settings/:path*",
    "/organization-settings/:path*",
    "/admin/:path*",
    "/welcome",
    "/join",
    "/api/:path*",
  ],
};
