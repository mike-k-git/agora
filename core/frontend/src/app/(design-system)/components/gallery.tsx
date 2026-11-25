"use client";

import { useState, useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  Ban,
  Bell,
  BookText,
  Building2,
  Check,
  CheckCircle2,
  ChevronRight,
  FilePlus2,
  FileQuestion,
  Info,
  LayoutDashboard,
  Plus,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  UserPlus,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";

import {
  ClauseStatusBadge,
  MotionStatusBadge,
  MotionTypeBadge,
} from "@/components/badges";
import { PageContainer, PageHeader, Section } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  FormError,
  FormInput,
  FormSelect,
  FormTextarea,
} from "@/components/ui/form-field";
import { LoadingSpinner } from "@/components/ui/spinner";
import type { ClauseStatus, MotionStatus } from "@/lib/api/types";
import {
  COLOR_TOKENS,
  NON_TEXT_PAIRS,
  TEXT_PAIRS,
  contrastRatio,
  tokenHex,
  type Theme,
} from "@/lib/design-tokens";

/**
 * The design system on one screen: the tokens, the type, the shapes, the icons,
 * and every primitive in every state.
 *
 * The point is to be able to see a change to the design system without
 * hunting for a page that happens to use it, to notice a variant that renders
 * wrong before it reaches a real screen, and to show the system as it is built,
 * in production too. The colours come from `src/lib/design-tokens.ts`, which a
 * test keeps equal to `globals.css`, and the contrast is computed, not typed.
 *
 * Text here is deliberately hard-coded rather than added to the dictionary:
 * these are labels for the people who build and review the interface, not
 * interface copy.
 */

const BUTTON_VARIANTS = [
  "default",
  "outline",
  "secondary",
  "ghost",
  "destructive",
  "link",
] as const;

const BUTTON_SIZES = ["xs", "sm", "default", "lg"] as const;

const BADGE_VARIANTS = [
  "default",
  "secondary",
  "destructive",
  "outline",
  "ghost",
  "link",
] as const;

const CARD_VARIANTS = [
  "default",
  "subtle",
  "muted",
  "accent",
  "destructive",
  "dashed",
] as const;

const MOTION_STATUSES: MotionStatus[] = [
  "DRAFT",
  "IN_PROGRESS",
  "PUBLISHED",
  "OPEN",
  "SEAL_IN_PROGRESS",
  "CLOSED_YES",
  "CLOSED_NO",
  "CANCELLED_NO_QUORUM",
  "CANCELLED_BY_ADMIN",
  "SEAL_FAILED",
];

const CLAUSE_STATUSES: ClauseStatus[] = ["active", "superseded", "repealed"];

/** A labelled row of specimens. */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-b border-border py-3 last:border-b-0 sm:flex-row sm:items-center sm:gap-4">
      <span className="w-32 shrink-0 font-mono text-xs text-muted-foreground">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** Light and dark side by side, from the token table. */
function Swatch({ hex, theme }: { hex: string; theme: Theme }) {
  return (
    <span className="flex items-center gap-1.5">
      <span
        className="size-6 shrink-0 rounded-md border border-border"
        style={{ background: hex }}
        title={`${theme}: ${hex}`}
      />
      <code className="font-mono text-xs text-muted-foreground">{hex}</code>
    </span>
  );
}

function ContrastCell({ ratio, needed }: { ratio: number; needed: number }) {
  const passes = ratio >= needed;
  return (
    <td className="px-3 py-2 tabular-nums">
      {ratio.toFixed(2)}
      <span className={passes ? "ml-1.5 text-primary" : "ml-1.5 text-destructive"}>
        {passes ? (needed === 3 ? "≥ 3" : "AA") : "fails"}
      </span>
    </td>
  );
}

const ICONS: [string, LucideIcon][] = [
  ["LayoutDashboard", LayoutDashboard],
  ["FilePlus2", FilePlus2],
  ["BookText", BookText],
  ["Users", Users],
  ["UserPlus", UserPlus],
  ["Building2", Building2],
  ["Bell", Bell],
  ["ArrowLeftRight", ArrowLeftRight],
  ["ArrowLeft", ArrowLeft],
  ["ChevronRight", ChevronRight],
  ["Plus", Plus],
  ["Trash2", Trash2],
  ["Check", Check],
  ["CheckCircle2", CheckCircle2],
  ["ThumbsUp", ThumbsUp],
  ["ThumbsDown", ThumbsDown],
  ["ShieldCheck", ShieldCheck],
  ["Info", Info],
  ["AlertTriangle", AlertTriangle],
  ["Ban", Ban],
  ["X", X],
];

const TYPE_SCALE = [
  ["text-2xl font-heading font-semibold", "Page title"],
  ["text-lg font-heading font-semibold", "Card title"],
  ["text-sm font-heading font-semibold", "Section title"],
  ["text-sm", "Body text"],
  ["text-xs text-muted-foreground", "Hints and dates"],
] as const;

const RADII = ["rounded-sm", "rounded-md", "rounded-lg", "rounded-xl", "rounded-2xl", "rounded-4xl"] as const;

/** The theme, switched here because the app's own switch lives in the account menu. */
const noSubscription = () => () => {};

function ThemeSwitch() {
  const { theme: chosen, setTheme } = useTheme();
  // The choice is in the browser's storage, so the server cannot know it: no button
  // is marked pressed until the page runs in the browser, and the HTML matches.
  const inBrowser = useSyncExternalStore(noSubscription, () => true, () => false);
  const theme = inBrowser ? chosen : undefined;
  return (
    <div role="group" aria-label="Theme" className="flex rounded-lg border border-border p-0.5">
      {(["light", "dark", "system"] as const).map((option) => (
        <Button
          key={option}
          size="sm"
          variant={theme === option ? "secondary" : "ghost"}
          aria-pressed={theme === option}
          onClick={() => setTheme(option)}
        >
          {option[0].toUpperCase() + option.slice(1)}
        </Button>
      ))}
    </div>
  );
}

export function DesignSystemGallery() {
  const [loading, setLoading] = useState(false);

  return (
    <PageContainer>
      <PageHeader
        title="Design system"
        description="The tokens, type, shapes and icons Agora is built from, and every primitive in every state. The rules behind them: core/frontend/docs/DESIGN-SYSTEM.md."
        actions={
          <div className="flex items-center gap-2">
            <ThemeSwitch />
            <Button onClick={() => setLoading((on) => !on)}>
              {loading ? "Stop loading" : "Show loading"}
            </Button>
          </div>
        }
      />

      <div className="mt-8 flex flex-col gap-10">
        <Section title="Colour">
          <p className="mb-3 max-w-2xl text-sm text-muted-foreground text-pretty">
            A warm paper background and a deep green: a calm document rather than a
            dashboard, trustworthy without the coldness of a bank. Every colour is a token,
            defined once for each theme; no screen sets a colour of its own.
          </p>
          <Card padding="none" className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Token</th>
                  <th className="px-3 py-2 font-medium">Light</th>
                  <th className="px-3 py-2 font-medium">Dark</th>
                  <th className="px-3 py-2 font-medium">Used for</th>
                </tr>
              </thead>
              <tbody>
                {COLOR_TOKENS.map((token) => (
                  <tr key={token.name} className="border-t border-border">
                    <td className="px-3 py-2"><code className="font-mono text-xs">{token.name}</code></td>
                    <td className="px-3 py-2"><Swatch hex={token.light} theme="light" /></td>
                    <td className="px-3 py-2"><Swatch hex={token.dark} theme="dark" /></td>
                    <td className="px-3 py-2 text-muted-foreground">{token.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </Section>

        <Section title="Contrast">
          <p className="mb-3 max-w-2xl text-sm text-muted-foreground text-pretty">
            WCAG 2 contrast of each text colour on the surface it is used on, computed from the
            tokens. Text needs 4.5:1 (AA), the focus ring 3:1. A unit test fails the build when a
            pair drops below.
          </p>
          <Card padding="none" className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Pair</th>
                  <th className="px-3 py-2 font-medium">Light</th>
                  <th className="px-3 py-2 font-medium">Dark</th>
                </tr>
              </thead>
              <tbody>
                {[...TEXT_PAIRS.map((pair) => [...pair, 4.5] as const), ...NON_TEXT_PAIRS.map((pair) => [...pair, 3] as const)].map(
                  ([text, surface, needed]) => (
                    <tr key={`${text}/${surface}`} className="border-t border-border">
                      <td className="px-3 py-2">
                        <code className="font-mono text-xs">{text}</code>
                        <span className="text-muted-foreground"> on </span>
                        <code className="font-mono text-xs">{surface}</code>
                      </td>
                      {(["light", "dark"] as const).map((theme) => (
                        <ContrastCell
                          key={theme}
                          needed={needed}
                          ratio={contrastRatio(tokenHex(text, theme), tokenHex(surface, theme))}
                        />
                      ))}
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </Card>
          <p className="mt-2 text-xs text-muted-foreground text-pretty">
            Borders (`border`, `input`) are 1.25:1 in light and 1.36:1 in dark: they separate, they
            do not carry meaning. A field is identified by its label and its fill, and its focus by
            the ring.
          </p>
        </Section>

        <Section title="Type">
          <div className="flex flex-col gap-4">
            <Row label="font-sans">
              <span className="font-sans text-lg">Plus Jakarta Sans — the interface</span>
            </Row>
            <Row label="Cyrillic">
              <span className="font-sans text-lg">Manrope — голосование по уставу дома</span>
            </Row>
            <Row label="font-doc">
              <span className="font-doc text-lg">Source Serif 4 — the text of a motion or a bylaw</span>
            </Row>
            <Row label="font-mono">
              <span className="font-mono text-sm">Geist Mono — 0x44B9…c1B9, receipt fields</span>
            </Row>
            {TYPE_SCALE.map(([classes, label]) => (
              <Row key={classes} label={classes.split(" ")[0]}>
                <span className={classes}>{label}</span>
              </Row>
            ))}
          </div>
        </Section>

        <Section title="Shape">
          <p className="mb-3 text-sm text-muted-foreground">
            One base radius, <code className="font-mono text-xs">--radius: 0.75rem</code>; every
            other corner is a multiple of it.
          </p>
          <div className="flex flex-wrap gap-4">
            {RADII.map((radius) => (
              <div key={radius} className="flex flex-col items-center gap-1.5">
                <div className={`size-16 border border-border bg-accent ${radius}`} />
                <code className="font-mono text-xs text-muted-foreground">{radius}</code>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Icons">
          <p className="mb-3 text-sm text-muted-foreground">
            One set, Lucide. Next to a label an icon is decoration (`aria-hidden`); alone in a
            button, the button carries the label.
          </p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-7">
            {ICONS.map(([name, Icon]) => (
              <div key={name} className="flex flex-col items-center gap-1.5 rounded-lg border border-border p-3">
                <Icon className="size-5" aria-hidden />
                <code className="font-mono text-[10px] text-muted-foreground">{name}</code>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Button">
          {BUTTON_VARIANTS.map((variant) => (
            <Row key={variant} label={variant}>
              {BUTTON_SIZES.map((size) => (
                <Button key={size} variant={variant} size={size} loading={loading}>
                  {size}
                </Button>
              ))}
              <Button variant={variant} disabled>
                disabled
              </Button>
              <Button variant={variant} size="icon" aria-label="Add">
                <Plus aria-hidden />
              </Button>
            </Row>
          ))}
        </Section>

        <Section title="Badge">
          <Row label="variants">
            {BADGE_VARIANTS.map((variant) => (
              <Badge key={variant} variant={variant}>
                {variant}
              </Badge>
            ))}
          </Row>
          <Row label="motion status">
            {MOTION_STATUSES.map((status) => (
              <MotionStatusBadge key={status} status={status} />
            ))}
          </Row>
          <Row label="motion type">
            <MotionTypeBadge motionType="OWNER_VOTING" />
            <MotionTypeBadge motionType="TENANT_VOTING" />
          </Row>
          <Row label="clause status">
            {CLAUSE_STATUSES.map((status) => (
              <ClauseStatusBadge key={status} status={status} />
            ))}
          </Row>
        </Section>

        <Section title="Card">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {CARD_VARIANTS.map((variant) => (
              <Card key={variant} variant={variant}>
                <p className="font-mono text-xs text-muted-foreground">{variant}</p>
                <p className="mt-1 text-sm">The panel every screen is built from.</p>
              </Card>
            ))}
          </div>
          <Row label="interactive">
            <Card interactive className="w-full">
              <p className="text-sm">Hover and focus me.</p>
            </Card>
          </Row>
          <Row label="padding=none">
            <Card padding="none" className="w-full">
              <p className="border-b border-border px-4 py-3 text-sm">First row</p>
              <p className="px-4 py-3 text-sm">Second row</p>
            </Card>
          </Row>
        </Section>

        <Section title="Form">
          <div className="flex max-w-md flex-col gap-4">
            <FormInput label="Label" placeholder="Placeholder" />
            <FormInput
              label="With hint"
              placeholder="Placeholder"
              description="A hint that sits under the control."
            />
            <FormInput
              label="With error"
              defaultValue="not valid"
              error="This value cannot be used."
            />
            <FormSelect
              label="Select"
              options={[
                { value: "a", label: "First option" },
                { value: "b", label: "Second option" },
              ]}
            />
            <FormTextarea label="Textarea" rows={3} placeholder="Placeholder" />
            <FormError>The action you tried did not work.</FormError>
          </div>
        </Section>

        <Section title="States">
          <Row label="spinner">
            <LoadingSpinner className="size-4" label="Loading" />
            <LoadingSpinner className="size-6" label="Loading" />
          </Row>
          <div className="mt-3 flex flex-col gap-4">
            <EmptyState title="Nothing here yet." />
            <EmptyState
              icon={FileQuestion}
              title="No results for that search."
              description="Try fewer words, or a clause number."
              action={<Button size="sm">Clear search</Button>}
            />
            <ErrorState message="The request failed." onRetry={() => {}} />
            <LoadingState rows={2} />
          </div>
        </Section>

        <Section title="Modal">
          <Dialog>
            <DialogTrigger render={<Button variant="outline" />}>
              Open modal
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Modal title</DialogTitle>
                <DialogDescription>
                  What this modal is asking the viewer to decide.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
                <Button>Confirm</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </Section>

        <Section title="Not shown here">
          <p className="text-sm text-muted-foreground text-pretty">
            Sidebar and AppHeader need the auth context and the current route, so
            they are only meaningful inside the real app shell.
          </p>
        </Section>
      </div>
    </PageContainer>
  );
}
