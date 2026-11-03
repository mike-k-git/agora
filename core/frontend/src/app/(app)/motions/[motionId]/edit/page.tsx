"use client";

import { use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";

import { MotionDraftForm } from "@/components/motions/motion-draft-form";
import { PageContainer, PageHeader } from "@/components/page-header";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError } from "@/components/ui/form-field";
import { WrongPanel } from "@/components/wrong-panel";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import {
  invalidateAfterMotionWrite,
  motionWriteNeedsReadBack,
} from "@/lib/api/motion-cache";
import { t } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import {
  toCoreMotionPatchBody,
  toMotionDraftFormValues,
  type MotionDraftFormValues,
  type MotionView,
} from "@/lib/schemas/motion-draft";

/**
 * Edits a saved draft, sending only what changed. Overlapping saves are
 * last-write-wins in Core, so sending less is what keeps a colleague's edit.
 */
function EditMotionForm({ motion }: { motion: MotionView }) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const save = useMutation({
    mutationFn: async (values: MotionDraftFormValues) => {
      const body = toCoreMotionPatchBody(values, motion);
      // Nothing changed: Core refuses an empty save, and there is nothing to send.
      return body === null ? motion : api.saveMotionDraft(motion.id, body);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.motion(motion.id), updated);
      invalidateAfterMotionWrite(queryClient);
      router.push(routes.motion(motion.id));
    },
    onError: (error) => {
      if (motionWriteNeedsReadBack(error)) {
        queryClient.invalidateQueries({ queryKey: queryKeys.motion(motion.id) });
      }
    },
  });

  return (
    <MotionDraftForm
      initialValues={toMotionDraftFormValues(motion)}
      askForBuilding={false}
      pending={save.isPending}
      submitLabel={t.common.save}
      onSubmit={(values) => save.mutateAsync(values).catch(() => {})}
    >
      {save.isError ? <FormError>{save.error.message}</FormError> : null}
    </MotionDraftForm>
  );
}

export default function EditMotionPage({
  params,
}: {
  params: Promise<{ motionId: string }>;
}) {
  const { motionId } = use(params);
  const canCreate = useCan("motion:create");

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.motion(motionId),
    queryFn: () => api.getMotion(motionId),
    enabled: canCreate,
  });

  if (!canCreate) {
    return (
      <PageContainer className="max-w-3xl">
        <PageHeader title={t.motions.form.editTitle} />
        <div className="mt-6">
          <WrongPanel />
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer className="max-w-3xl">
      <Button variant="ghost" size="sm" render={<Link href={routes.motion(motionId)} />}>
        <ArrowLeft aria-hidden />
        {t.motions.form.backToMotion}
      </Button>

      <PageHeader className="mt-4" title={t.motions.form.editTitle} />

      {isPending ? <LoadingState className="mt-6" rows={3} /> : null}
      {isError ? (
        <ErrorState className="mt-6" error={error} onRetry={() => refetch()} />
      ) : null}

      {data && !data.isEditableDraft ? (
        <Card render={<p />} className="mt-6 text-sm text-muted-foreground text-pretty">
          {t.motions.form.noLongerDraft}
        </Card>
      ) : null}

      {data?.isEditableDraft ? <EditMotionForm key={data.id} motion={data} /> : null}
    </PageContainer>
  );
}
