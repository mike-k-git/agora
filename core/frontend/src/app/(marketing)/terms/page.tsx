import type { Metadata } from "next";

import { LegalDocumentView } from "@/components/legal/legal-document";
import { readLegalDocument } from "@/lib/legal";
import { t } from "@/lib/i18n";

export const metadata: Metadata = { title: t.legal.termsTitle };

export default async function TermsPage() {
  return <LegalDocumentView source={await readLegalDocument("terms-of-service")} />;
}
