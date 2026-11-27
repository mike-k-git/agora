import type { Metadata } from "next";

import { DesignSystemGallery } from "./gallery";

/**
 * The design system, on one public page: the tokens with their contrast, the
 * type, the shapes, the icons, and every primitive in every state.
 *
 * Public in production too, because it is the design system's own evidence: it
 * renders the components the app is built from, with no data and no session. Not
 * for search engines, like the rest of the app.
 */
export const metadata: Metadata = {
  title: "Design system",
  robots: { index: false, follow: false },
};

export default function DesignSystemPage() {
  return <DesignSystemGallery />;
}
