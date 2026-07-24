import { NextRequest, NextResponse } from "next/server";
import { routes } from "@/lib/routes";
import { jwtVerify } from "jose";
import { isAuthIdentity } from "@/lib/api/types";

const ADMIN_ONLY_PATHS = [routes.admin, routes.motionsNew];

const secretKey = new TextEncoder().encode(process.env.JWT_SECRET);

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const isAdminOnlyPath = ADMIN_ONLY_PATHS.some((path) => pathname.startsWith(path));
  if (!isAdminOnlyPath) {
    return NextResponse.next();
  }

  const token = request.cookies.get("session")?.value;
  if (!token) {
    return NextResponse.redirect(new URL(routes.dashboard, request.url));
  }

  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(token, secretKey));
  } catch {
    return NextResponse.redirect(new URL(routes.dashboard, request.url));
  }

  if (!isAuthIdentity(payload) || !payload.isAdmin) {
    return NextResponse.redirect(new URL(routes.dashboard, request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*", "/motions/new"],
};
