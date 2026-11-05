"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { FilePlus2, Plus } from "lucide-react";

import { BuildingSelect, useTargetOrg } from "@/components/building-select";
import { PageContainer, PageHeader } from "@/components/page-header";
import { ProposalCard } from "@/components/proposals/proposal-card";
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
import {
  FormField,
  FormInput,
  FormTextarea,
  FormError,
} from "@/components/ui/form-field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { Reaction } from "@/lib/api/types";
import {
  createProposalSchema,
  type CreateProposalValues,
} from "@/lib/schemas/proposal";
import { routes } from "@/lib/routes";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

type Status = "open" | "archived";

/** Turns a proposal that has gathered support into a draft motion. */
function DraftMotionButton({ proposalId }: { proposalId: string }) {
  const t = useT();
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
  const t = useT();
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
  if (isError) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (data.length === 0) {
    return (
      <EmptyState
        title={status === "open" ? t.proposals.emptyOpen : t.proposals.emptyArchived}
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
      {react.isError ? <ErrorState error={react.error} /> : null}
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
  const t = useT();
  const queryClient = useQueryClient();
  const { defaultOrgId, mustChoose } = useTargetOrg();

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useLocalizedForm<CreateProposalValues>({
    resolver: zodResolver(createProposalSchema(t)),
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
      <DialogContent className="sm:min-w-lg">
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
            <FormField label={t.organization.field} error={errors.orgId?.message}>
              {(control) => <BuildingSelect {...register("orgId")} {...control} />}
            </FormField>
          ) : null}

          <FormInput
            label={t.proposals.fieldTitle}
            placeholder={t.proposals.fieldTitlePlaceholder}
            error={errors.title?.message}
            {...register("title")}
          />

          <FormTextarea
            label={t.proposals.fieldBody}
            rows={6}
            placeholder={t.proposals.fieldBodyPlaceholder}
            error={errors.body?.message}
            {...register("body")}
          />

          {create.isError ? (
            <FormError>{create.error.message}</FormError>
          ) : null}
        </form>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t.common.cancel}
          </Button>
          <Button type="submit" form="proposal-form" loading={create.isPending}>
            {create.isPending ? t.common.submitting : t.proposals.submitConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function ProposalsPage() {
  const t = useT();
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
