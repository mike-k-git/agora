import type { Metadata } from "next";
import { Geist_Mono, Manrope, Plus_Jakarta_Sans, Source_Serif_4 } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "next-themes";

import { I18nProvider } from "@/lib/i18n/provider";
import { getLocale, getSavedLocale, getT } from "@/lib/i18n/server";
import { openGraph, siteOrigin } from "@/lib/metadata";

/*
 * No face is preloaded (#375). In the production build the preload hints reach the
 * browser only in the RSC payload, after the stylesheet has asked for the fonts, so
 * Firefox reports each of them as "preloaded but not used". Source Serif 4 and Geist
 * Mono are not used on most pages at all. The stylesheet loads every face that a page
 * draws, and `display: swap` (the default) shows the text in the fallback meanwhile.
 */
const jakartaSans = Plus_Jakarta_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  preload: false,
  // Its fallback is the system's Arial, which has Cyrillic and would catch Russian first.
  adjustFontFallback: false,
});

/**
 * Plus Jakarta Sans has no Cyrillic, so Russian reaches this face, listed after it in
 * the font stack. A browser downloads it only for a page that has those letters.
 */
const cyrillicSans = Manrope({
  variable: "--font-cyrillic",
  subsets: ["cyrillic"],
  preload: false,
});

const sourceSerif = Source_Serif_4({
  variable: "--font-doc",
  subsets: ["latin", "cyrillic"],
  preload: false,
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  preload: false,
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return {
    metadataBase: new URL(await siteOrigin()),
    title: {
      default: t.common.appName,
      template: `%s · ${t.common.appName}`,
    },
    description: t.meta.description,
    openGraph: await openGraph(),
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [locale, saved] = await Promise.all([getLocale(), getSavedLocale()]);

  return (
    <html
      lang={locale}
      className={`${jakartaSans.variable} ${cyrillicSans.variable} ${sourceSerif.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
        <body className="min-h-full flex flex-col" suppressHydrationWarning>
          <ThemeProvider
            attribute="class"
            defaultTheme="system"
            enableSystem
            storageKey="theme"
          >
            <I18nProvider locale={locale} saved={saved}>
              {children}
            </I18nProvider>
          </ThemeProvider>
        </body>
    </html>
  );
}
