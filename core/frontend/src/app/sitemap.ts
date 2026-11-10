import type { MetadataRoute } from "next";

import { siteOrigin } from "@/lib/metadata";
import { routes } from "@/lib/routes";

/** The pages anyone can open. Each language is served at the same address. */
const PUBLIC = [routes.home, routes.login, routes.register, routes.privacy, routes.terms, routes.verify];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = await siteOrigin();
  return PUBLIC.map((path) => ({ url: `${origin}${path === routes.home ? "" : path}` }));
}
