"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";

import { useTargetOrg } from "@/components/building-select";
import { MotionDraftForm } from "@/components/motions/motion-draft-form";
import { PageContainer, PageHeader } from "@/components/page-header";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/form-field";
import { WrongPanel } from "@/components/wrong-panel";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import {
  invalidateAfterMotionWrite,
  motionOutcomeUnknown,
} from "@/lib/api/motion-cache";
import { toDateTimeLocalValue } from "@/lib/format";
import { routes } from "@/lib/routes";
import {
  toCoreMotionCreateBody,
  type MotionDraftFormValues,
} from "@/lib/schemas/motion-draft";
import { useT } from "@/lib/i18n/provider";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Saves a new draft, and stops there: a draft is published from its own page,
 * once it is saved. If the answer is lost there is no id to read back and no way
 * to recognise the draft by its title, so the page says so and sends nothing.
 */
function NewMotionForm({
  initialTitle,
  initialDescription,
}: {
  initialTitle: string;
  initialDescription: string;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { defaultOrgId, mustChoose } = useTargetOrg();

  // Reading the clock is impure, so this is computed once, not on every render.
  const [initialValues] = useState<MotionDraftFormValues>(() => ({
    orgId: defaultOrgId,
    title: initialTitle,
    description: initialDescription,
    voteType: "TENANT_VOTING",
    quorumPercent: "50",
    passingPercent: "50",
    opensAt: toDateTimeLocalValue(new Date(Date.now() + DAY)),
    closesAt: toDateTimeLocalValue(new Date(Date.now() + 8 * DAY)),
  }));

  const create = useMutation({
    mutationFn: (values: MotionDraftFormValues) =>
      api.createMotionDraft(toCoreMotionCreateBody(values)),
    onSuccess: (motion) => {
      queryClient.setQueryData(queryKeys.motion(motion.id), motion);
      invalidateAfterMotionWrite(queryClient);
      router.push(routes.motion(motion.id));
    },
  });

  return (
    <PageContainer className="max-w-3xl">
      <Button variant="ghost" size="sm" render={<Link href={routes.motions} />}>
        <ArrowLeft aria-hidden />
        {t.motions.title}
      </Button>

      <PageHeader
        className="mt-4"
        title={t.motions.form.title}
        description={t.motions.form.subtitle}
      />

      <MotionDraftForm
        initialValues={initialValues}
        askForBuilding={mustChoose}
        pending={create.isPending}
        submitLabel={t.motions.form.saveDraft}
        onSubmit={(values) =>
          // Unless the viewer was asked, the building is the one the switcher
          // shows now, not the one it showed when this form opened.
          create.mutateAsync(mustChoose ? values : { ...values, orgId: defaultOrgId }).catch(() => {})
        }
      >
        {create.isError ? (
          <FormError>
            {motionOutcomeUnknown(create.error)
              ? t.motions.form.createOutcomeUnknown
              : create.error.message}
          </FormError>
        ) : null}
      </MotionDraftForm>
    </PageContainer>
  );
}

/**
 * Decides what the form starts from, then mounts it. A motion can be drafted out
 * of a proposal: the words are copied, not linked, because the building votes on
 * the words in the motion.
 */
export default function NewMotionPage() {
  const t = useT();
  const canCreate = useCan("motion:create");
  const fromProposalId = useSearchParams().get("fromProposal");

  const source = useQuery({
    queryKey: queryKeys.proposal(fromProposalId ?? ""),
    queryFn: () => api.getProposal(fromProposalId as string),
    enabled: Boolean(fromProposalId) && canCreate,
  });

  // The proxy guards the route on request, but a panel switch happens on the
  // client and would otherwise leave this form mounted and submittable.
  if (!canCreate) {
    return (
      <PageContainer className="max-w-3xl">
        <PageHeader title={t.motions.form.title} />
        <div className="mt-6">
          <WrongPanel />
        </div>
      </PageContainer>
    );
  }

  if (fromProposalId && source.isPending) {
    return (
      <PageContainer className="max-w-3xl">
        <PageHeader title={t.motions.form.title} />
        <LoadingState className="mt-6" rows={3} />
      </PageContainer>
    );
  }

  if (fromProposalId && source.isError) {
    return (
      <PageContainer className="max-w-3xl">
        <PageHeader title={t.motions.form.title} />
        <ErrorState className="mt-6" error={source.error} onRetry={() => source.refetch()} />
      </PageContainer>
    );
  }

  return (
    <NewMotionForm
      initialTitle={source.data?.title ?? ""}
      initialDescription={source.data?.body ?? ""}
    />
  );
}
