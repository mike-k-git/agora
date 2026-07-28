"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { FilePlus2, Plus } from "lucide-react";

import { BuildingSelect, useTargetOrg } from "@/components/building-select";
import { PageContainer, PageHeader } from "@/components/page-header";
import { ProposalCard } from "@/components/proposal-card";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { Reaction } from "@/lib/api/types";
import {
  createProposalSchema,
  type CreateProposalValues,
} from "@/lib/schemas/proposal";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

type Status = "open" | "archived";

/** Turns a proposal that has gathered support into a draft motion. */
function DraftMotionButton({ proposalId }: { proposalId: string }) {
  return (
    <Button
      variant="outline"
      size="sm"
      render={<Link href={`${routes.motionsNew}?fromProposal=${proposalId}`} />}
    >
      <FilePlus2 aria-hidden />
      {t.admin.createMotionFrom}
    </Button>
  );
}

function ProposalList({ status }: { status: Status }) {
  const queryClient = useQueryClient();
  const canReact = useCan("proposal:react");
  const canDraftMotion = useCan("motion:create");

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.proposals(status),
    queryFn: () => api.getProposals(status),
  });

  const react = useMutation({
    mutationFn: ({
      proposalId,
      reaction,
    }: {
      proposalId: string;
      reaction: Reaction | null;
    }) => api.react(proposalId, reaction),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.proposal(updated.id), updated);
      queryClient.invalidateQueries({ queryKey: ["proposals"] });
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
  });

  if (isPending) return <LoadingState rows={3} />;
  if (isError) return <ErrorState message={error.message} onRetry={() => refetch()} />;
  if (data.length === 0) {
    return (
      <EmptyState
        message={status === "open" ? t.proposals.emptyOpen : t.proposals.emptyArchived}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {data.map((proposal) => (
        <ProposalCard
          key={proposal.id}
          proposal={proposal}
          pending={react.isPending && react.variables?.proposalId === proposal.id}
          // Reacting is a resident's way of saying "me too". Administration
          // reads the counts and leaves them alone.
          onReact={
            canReact
              ? (reaction) => react.mutate({ proposalId: proposal.id, reaction })
              : undefined
          }
          action={
            canDraftMotion && proposal.status === "open" ? (
              <DraftMotionButton proposalId={proposal.id} />
            ) : null
          }
        />
      ))}
      {react.isError ? <ErrorState message={react.error.message} /> : null}
    </div>
  );
}

function SubmitProposalDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { defaultOrgId, mustChoose } = useTargetOrg();

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<CreateProposalValues>({
    resolver: zodResolver(createProposalSchema),
    defaultValues: { orgId: defaultOrgId, title: "", body: "" },
  });

  const create = useMutation({
    mutationFn: (values: CreateProposalValues) => api.createProposal(values),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["proposals"] });
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      reset();
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t.proposals.submitTitle}</DialogTitle>
          <DialogDescription>{t.proposals.submitDescription}</DialogDescription>
        </DialogHeader>

        <form
          id="proposal-form"
          onSubmit={handleSubmit((values) => create.mutate(values))}
          noValidate
          className="flex flex-col gap-4"
        >
          {mustChoose ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="proposal-org">{t.organization.field}</Label>
              <BuildingSelect
                id="proposal-org"
                aria-invalid={Boolean(errors.orgId)}
                {...register("orgId")}
              />
              {errors.orgId ? (
                <p className="text-xs text-destructive">{errors.orgId.message}</p>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="proposal-title">{t.proposals.fieldTitle}</Label>
            <Input
              id="proposal-title"
              placeholder={t.proposals.fieldTitlePlaceholder}
              aria-invalid={Boolean(errors.title)}
              {...register("title")}
            />
            {errors.title ? (
              <p className="text-xs text-destructive">{errors.title.message}</p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="proposal-body">{t.proposals.fieldBody}</Label>
            <Textarea
              id="proposal-body"
              rows={6}
              placeholder={t.proposals.fieldBodyPlaceholder}
              aria-invalid={Boolean(errors.body)}
              {...register("body")}
            />
            {errors.body ? (
              <p className="text-xs text-destructive">{errors.body.message}</p>
            ) : null}
          </div>

          {create.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {create.error.message}
            </p>
          ) : null}
        </form>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t.common.cancel}
          </Button>
          <Button type="submit" form="proposal-form" disabled={create.isPending}>
            {create.isPending ? t.common.submitting : t.proposals.submitConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function ProposalsPage() {
  const canSubmit = useCan("proposal:create");
  const [status, setStatus] = useState<Status>("open");
  const [submitOpen, setSubmitOpen] = useState(false);

  return (
    <PageContainer>
      <PageHeader
        title={t.proposals.title}
        description={t.proposals.subtitle}
        actions={
          canSubmit ? (
            <Button onClick={() => setSubmitOpen(true)}>
              <Plus aria-hidden />
              {t.proposals.submit}
            </Button>
          ) : null
        }
      />

      <Tabs
        value={status}
        onValueChange={(value) => setStatus(value as Status)}
        className="mt-6"
      >
        <TabsList>
          <TabsTrigger value="open">{t.proposals.tabOpen}</TabsTrigger>
          <TabsTrigger value="archived">{t.proposals.tabArchived}</TabsTrigger>
        </TabsList>

        <TabsContent value="open" className="mt-4">
          <ProposalList status="open" />
        </TabsContent>
        <TabsContent value="archived" className="mt-4">
          <ProposalList status="archived" />
        </TabsContent>
      </Tabs>

      <SubmitProposalDialog open={submitOpen} onOpenChange={setSubmitOpen} />
    </PageContainer>
  );
}
