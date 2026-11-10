import type { MetadataRoute } from "next";

import { siteOrigin } from "@/lib/metadata";
import { routes } from "@/lib/routes";

/** The signed-in app, the invite and welcome pages, and the BFF. A crawler only meets a sign-in there. */
const PRIVATE = [
  routes.welcome,
  routes.join,
  routes.dashboard,
  routes.motions,
  routes.bylaws,
  routes.proposals,
  routes.units,
  routes.notifications,
  routes.search,
  routes.chat,
  routes.settings,
  routes.organizationSettings,
  "/api",
];

/** Public pages may be indexed. Everything behind a session may not. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  return {
    rules: { userAgent: "*", allow: routes.home, disallow: PRIVATE },
    sitemap: `${await siteOrigin()}/sitemap.xml`,
  };
}
