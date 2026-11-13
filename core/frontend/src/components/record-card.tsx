import type { ReactNode } from "react";
import Link from "next/link";

import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The shell every record in this app is shown in — a motion, a proposal, a
 * notification.
 *
 * They were three hand-rolled `<div>`s with the same six utility classes, and
 * they had already drifted: different padding on mobile, different focus rings,
 * two different ideas of what "archived" looks like. The point of pulling the
 * shell out is not to save lines but to make "an inactive record" and "a record
 * that wants attention" mean one thing across the app.
 *
 * Structure inside is deliberately composed rather than configured. A card that
 * took `title`, `body` and `badges` as props would grow a prop every time one
 * of the three needed something the others do not — and they all do.
 */

/** The tones a record can carry. They are `Card` variants, named for records. */
type Tone = "default" | "muted" | "accent";

/**
 * `href` makes the whole card a link. Leave it off when the card contains
 * buttons — a button inside an anchor is invalid, and the click target becomes
 * ambiguous. Those cards put the link on `RecordTitle` instead.
 */
export function RecordCard({
  href,
  onOpen,
  tone = "default",
  className,
  children,
}: {
  href?: string;
  /** Runs when the card's link is followed. Only with `href`. */
  onOpen?: () => void;
  tone?: Tone;
  className?: string;
  children: ReactNode;
}) {
  if (!href) {
    return (
      <Card
        render={<article />}
        variant={tone}
        padding="lg"
        className={cn("block", className)}
      >
        {children}
      </Card>
    );
  }

  return (
    <Card
      render={<Link href={href} onClick={onOpen} />}
      variant={tone}
      padding="lg"
      interactive
      className={cn("group block", className)}
    >
      {children}
    </Card>
  );
}

/** Badges and timestamps above the title. Anything pushed right uses `ml-auto`. */
export function RecordMeta({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2 text-xs", className)}>
      {children}
    </div>
  );
}

export function RecordTitle({
  href,
  className,
  children,
}: {
  href?: string;
  className?: string;
  children: ReactNode;
}) {
  const text = cn(
    "mt-3 font-heading text-base leading-snug font-semibold text-balance",
    className,
  );

  if (!href) {
    // Inside a linked card the whole surface is the target, so the heading
    // only has to pick up the parent's hover state.
    return <h3 className={cn(text, "group-hover:text-primary")}>{children}</h3>;
  }

  return (
    <h3 className={text}>
      <Link
        href={href}
        className="hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        {children}
      </Link>
    </h3>
  );
}

export function RecordBody({
  clamp = false,
  className,
  children,
}: {
  clamp?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <p
      className={cn(
        "mt-1.5 text-sm text-muted-foreground text-pretty",
        clamp && "line-clamp-3",
        className,
      )}
    >
      {children}
    </p>
  );
}

/** A quieter block inside the card: an archive reason, a cancellation note. */
export function RecordNote({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card variant="subtle" padding="sm" className={cn("mt-3 rounded-lg", className)}>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 text-sm text-pretty">{children}</p>
    </Card>
  );
}

export function RecordFooter({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("mt-3 flex flex-wrap items-center gap-x-4 gap-y-2", className)}>
      {children}
    </div>
  );
}
