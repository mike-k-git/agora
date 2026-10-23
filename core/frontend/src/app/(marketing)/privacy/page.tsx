import type { Metadata } from "next";

import { LegalDocumentView } from "@/components/legal/legal-document";
import { readLegalDocument } from "@/lib/legal";
import { t } from "@/lib/i18n";

export const metadata: Metadata = { title: t.legal.privacyTitle };

export default async function PrivacyPage() {
  return <LegalDocumentView source={await readLegalDocument("privacy-policy")} />;
}
