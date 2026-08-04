"use client";

import { useState } from "react";
import { notFound } from "next/navigation";
import { FileQuestion, Plus } from "lucide-react";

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

/**
 * Every primitive, in every state, on one screen.
 *
 * The point is to be able to see a change to the design system without
 * hunting for a page that happens to use it — and to notice a variant that
 * renders wrong before it reaches a real screen.
 *
 * Dev only — in production the route 404s. Text here is deliberately
 * hard-coded rather than added to the dictionary: these are labels for
 * developers, not interface copy.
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

export default function ComponentGalleryPage() {
  const [loading, setLoading] = useState(false);

  // A 404 rather than an empty page: in production this route does not exist.
  if (process.env.NODE_ENV === "production") {
    notFound();
  }

  return (
    <PageContainer>
      <PageHeader
        title="Component gallery"
        description="Every design-system primitive in every variant. Development only."
        actions={
          <Button onClick={() => setLoading((on) => !on)}>
            {loading ? "Stop loading" : "Show loading"}
          </Button>
        }
      />

      <div className="mt-8 flex flex-col gap-10">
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
