import { SiteFooter } from "@/components/layout/site-footer";

/** The public pages, each with the legal links under it. */
export default function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <div className="flex flex-1 flex-col">{children}</div>
      <SiteFooter />
    </>
  );
}
