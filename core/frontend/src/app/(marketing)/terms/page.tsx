import type { Metadata } from "next";

import { LegalDocumentView } from "@/components/legal/legal-document";
import { getLocale, getT } from "@/lib/i18n/server";
import { openGraph } from "@/lib/metadata";
import { routes } from "@/lib/routes";
import { readLegalDocument } from "@/lib/legal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t.legal.termsTitle, openGraph: await openGraph({ path: routes.terms, title: t.legal.termsTitle }) };
}

export default async function TermsPage() {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  return (
    <LegalDocumentView
      source={await readLegalDocument("terms-of-service", locale)}
      notice={t.legal.translationNotice}
    />
  );
}
