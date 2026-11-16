import type { Metadata } from "next";

import { LegalDocumentView } from "@/components/legal/legal-document";
import { getLocale, getT } from "@/lib/i18n/server";
import { openGraph } from "@/lib/metadata";
import { routes } from "@/lib/routes";
import { readLegalDocument } from "@/lib/legal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t.legal.privacyTitle, openGraph: await openGraph({ path: routes.privacy, title: t.legal.privacyTitle }) };
}

export default async function PrivacyPage() {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  return (
    <LegalDocumentView
      source={await readLegalDocument("privacy-policy", locale)}
      notice={t.legal.translationNotice}
    />
  );
}
