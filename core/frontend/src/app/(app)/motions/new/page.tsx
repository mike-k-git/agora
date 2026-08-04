"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowLeft } from "lucide-react";

import { BuildingSelect, useTargetOrg } from "@/components/building-select";
import { PageContainer, PageHeader } from "@/components/page-header";
import { ErrorState, LoadingState } from "@/components/states";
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
  FormSelect,
  FormTextarea,
  FormError,
} from "@/components/ui/form-field";
import { WrongPanel } from "@/components/wrong-panel";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import {
  AMENDMENT_KINDS,
  createMotionFormSchema,
  toAmendment,
  type AmendmentKind,
  type CreateMotionFormValues,
} from "@/lib/schemas/motion";
import { toDateTimeLocalValue } from "@/lib/format";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

const DAY = 24 * 60 * 60 * 1000;

const MOTION_TYPE_OPTIONS = [
  { value: "TENANT_VOTING", label: t.motions.form.fieldTypeTenant },
  { value: "OWNER_VOTING", label: t.motions.form.fieldTypeOwner },
] as const;

/* Built from `AMENDMENT_KINDS` rather than written out, so a kind added to the
   schema cannot quietly go missing from the form. */
const AMENDMENT_LABEL: Record<AmendmentKind, string> = {
  none: t.motions.form.amendmentNone,
  amend: t.motions.form.amendmentAmend,
  repeal: t.motions.form.amendmentRepeal,
  new: t.motions.form.amendmentNew,
};

const AMENDMENT_OPTIONS = AMENDMENT_KINDS.map((value) => ({
  value,
  label: AMENDMENT_LABEL[value],
}));

/**
 * The form proper. It is mounted only once its starting values are known, so
 * `defaultValues` is right on the first render and nothing has to be pushed
 * into the form afterwards — no `reset` in an effect, which the React Compiler
 * lint rules would refuse anyway.
 */
function NewMotionForm({
  initialTitle,
  initialDescription,
  initialAmendmentKind,
  initialClauseId,
}: {
  initialTitle: string;
  initialDescription: string;
  initialAmendmentKind: AmendmentKind;
  initialClauseId: string;
}) {
  const router = useRouter();
  const { defaultOrgId, mustChoose } = useTargetOrg();
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Reading the clock is impure, so the default window is computed once in a
  // lazy state initialiser rather than on every render.
  const [defaultWindow] = useState(() => ({
    opensAt: toDateTimeLocalValue(new Date(Date.now() + DAY)),
    closesAt: toDateTimeLocalValue(new Date(Date.now() + 8 * DAY)),
  }));

  const {
    register,
    handleSubmit,
    control,
    getValues,
    formState: { errors },
  } = useForm<CreateMotionFormValues>({
    resolver: zodResolver(createMotionFormSchema),
    defaultValues: {
      orgId: defaultOrgId,
      title: initialTitle,
      description: initialDescription,
      motionType: "TENANT_VOTING",
      quorumThreshold: 50,
      opensAt: defaultWindow.opensAt,
      closesAt: defaultWindow.closesAt,
      amendmentKind: initialAmendmentKind,
      clauseId: initialClauseId,
      proposedText: "",
      newClauseNumber: "",
      newClauseTitle: "",
    },
  });

  // `useWatch` instead of `watch()` — the latter returns a function the React
  // Compiler cannot memoize, which disables optimisation for the whole page.
  const amendmentKind = useWatch({ control, name: "amendmentKind" });
  const targetOrgId = useWatch({ control, name: "orgId" });

  // Clauses belong to one building, so the list follows the choice above it.
  const { data: clauseOptions } = useQuery({
    queryKey: queryKeys.clauseOptions(targetOrgId),
    queryFn: () => api.getClauseOptions(targetOrgId),
    enabled: targetOrgId.length > 0,
  });

  const touchesExistingClause = amendmentKind === "amend" || amendmentKind === "repeal";
  const needsWording = amendmentKind === "amend" || amendmentKind === "new";

  const create = useMutation({
    mutationFn: ({
      values,
      publish,
    }: {
      values: CreateMotionFormValues;
      publish: boolean;
    }) =>
      api.createMotion({
        title: values.title,
        description: values.description,
        orgId: values.orgId,
        motionType: values.motionType,
        quorumThreshold: values.quorumThreshold,
        opensAt: new Date(values.opensAt).toISOString(),
        closesAt: new Date(values.closesAt).toISOString(),
        amendment: toAmendment(values),
        publish,
      }),
    onSuccess: (motion) => {
      queryClient.invalidateQueries({ queryKey: ["motions"] });
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
      setConfirmOpen(false);
      router.push(routes.motion(motion.id));
    },
  });

  // Publishing goes through a confirmation dialog; saving a draft does not.
  const submitDraft = handleSubmit((values) => create.mutate({ values, publish: false }));
  const submitPublish = handleSubmit(() => setConfirmOpen(true));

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

      <form className="mt-6 flex flex-col gap-5" noValidate>
        {/* Only asked when the answer is open. It comes first because the
            clause list below depends on it. */}
        {mustChoose ? (
          <FormField label={t.organization.field} error={errors.orgId?.message}>
            {(control) => <BuildingSelect {...register("orgId")} {...control} />}
          </FormField>
        ) : null}

        <FormInput
          label={t.motions.form.fieldTitle}
          placeholder={t.motions.form.fieldTitlePlaceholder}
          error={errors.title?.message}
          {...register("title")}
        />

        <FormTextarea
          label={t.motions.form.fieldDescription}
          rows={6}
          placeholder={t.motions.form.fieldDescriptionPlaceholder}
          error={errors.description?.message}
          {...register("description")}
        />

        <div className="grid gap-5 sm:grid-cols-2">
          <FormSelect
            label={t.motions.form.fieldType}
            options={MOTION_TYPE_OPTIONS}
            {...register("motionType")}
          />

          <FormInput
            label={t.motions.form.fieldQuorum}
            type="number"
            min={1}
            max={100}
            error={errors.quorumThreshold?.message}
            {...register("quorumThreshold", { valueAsNumber: true })}
          />
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <FormInput
            label={t.motions.form.fieldOpensAt}
            type="datetime-local"
            error={errors.opensAt?.message}
            {...register("opensAt")}
          />

          <FormInput
            label={t.motions.form.fieldClosesAt}
            type="datetime-local"
            error={errors.closesAt?.message}
            {...register("closesAt")}
          />
        </div>

        {/* The bylaws can only be changed through a motion, so the choice of
            what kind of change this is belongs on this form and nowhere else. */}
        <FormSelect
          label={t.motions.form.fieldAmendment}
          options={AMENDMENT_OPTIONS}
          {...register("amendmentKind")}
        />

        {touchesExistingClause ? (
          <FormSelect
            label={t.motions.form.fieldClause}
            error={errors.clauseId?.message}
            options={[
              { value: "", label: t.motions.form.fieldClauseNone },
              ...(clauseOptions ?? []).map((option) => ({
                value: option.id,
                label: option.label,
              })),
            ]}
            {...register("clauseId")}
          />
        ) : null}

        {amendmentKind === "repeal" ? (
          <p className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground text-pretty">
            {t.motions.form.repealNotice}
          </p>
        ) : null}

        {amendmentKind === "new" ? (
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
            <FormInput
              label={t.motions.form.fieldNewClauseNumber}
              placeholder={t.motions.form.fieldNewClauseNumberPlaceholder}
              error={errors.newClauseNumber?.message}
              {...register("newClauseNumber")}
            />
            <FormInput
              label={t.motions.form.fieldNewClauseTitle}
              placeholder={t.motions.form.fieldNewClauseTitlePlaceholder}
              error={errors.newClauseTitle?.message}
              {...register("newClauseTitle")}
            />
          </div>
        ) : null}

        {needsWording ? (
          <FormTextarea
            label={t.motions.form.fieldProposedText}
            rows={5}
            placeholder={t.motions.form.fieldProposedTextPlaceholder}
            error={errors.proposedText?.message}
            {...register("proposedText")}
          />
        ) : null}

        {create.isError ? (
          <FormError>{create.error.message}</FormError>
        ) : null}

        <div className="flex flex-wrap gap-2 border-t border-border pt-5">
          <Button
            type="button"
            variant="outline"
            loading={create.isPending}
            onClick={submitDraft}
          >
            {t.motions.form.saveDraft}
          </Button>
          <Button type="button" loading={create.isPending} onClick={submitPublish}>
            {t.motions.form.publish}
          </Button>
        </div>
      </form>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.motions.form.publishTitle}</DialogTitle>
            <DialogDescription>{t.motions.form.publishDescription}</DialogDescription>
          </DialogHeader>

          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              loading={create.isPending}
              onClick={() => create.mutate({ values: getValues(), publish: true })}
            >
              {t.motions.form.publishConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}

/**
 * Decides what the form starts from, then mounts it.
 *
 * A motion can be raised from scratch or drafted out of a proposal that has
 * gathered support. The proposal is copied, not linked: the building votes on
 * the words in the motion, and a later edit to the proposal must not change
 * what was voted on. `?fromProposal=` is a starting point, nothing more.
 */
export default function NewMotionPage() {
  const canCreate = useCan("motion:create");
  const searchParams = useSearchParams();
  const fromProposalId = searchParams.get("fromProposal");

  // The bylaws pages link here to start a change, so the form can open already
  // pointed at the right clause and the right kind of change. Anything the URL
  // cannot justify falls back to "no change to the bylaws".
  const requestedKind = searchParams.get("amendment");
  const initialAmendmentKind: AmendmentKind = (
    AMENDMENT_KINDS as readonly string[]
  ).includes(requestedKind ?? "")
    ? (requestedKind as AmendmentKind)
    : "none";

  const source = useQuery({
    queryKey: queryKeys.proposal(fromProposalId ?? ""),
    queryFn: () => api.getProposal(fromProposalId as string),
    enabled: Boolean(fromProposalId) && canCreate,
  });

  // Raising a motion is an administrative act. The proxy guards the route on
  // request, but a panel switch happens client-side and would otherwise leave
  // this form mounted and submittable.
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
        <ErrorState
          className="mt-6"
          message={source.error.message}
          onRetry={() => source.refetch()}
        />
      </PageContainer>
    );
  }

  return (
    <NewMotionForm
      initialTitle={source.data?.title ?? ""}
      initialDescription={source.data?.body ?? ""}
      initialAmendmentKind={initialAmendmentKind}
      initialClauseId={searchParams.get("clauseId") ?? ""}
    />
  );
}
