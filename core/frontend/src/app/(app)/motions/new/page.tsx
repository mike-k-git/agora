"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AlertCircle, ArrowLeft } from "lucide-react";

import { BuildingSelect, SELECT_CLASS, useTargetOrg } from "@/components/building-select";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="text-xs text-destructive">
      {message}
    </p>
  );
}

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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="orgId">{t.organization.field}</Label>
            <BuildingSelect
              id="orgId"
              aria-invalid={Boolean(errors.orgId)}
              aria-describedby={errors.orgId ? "org-error" : undefined}
              {...register("orgId")}
            />
            <FieldError id="org-error" message={errors.orgId?.message} />
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="title">{t.motions.form.fieldTitle}</Label>
          <Input
            id="title"
            placeholder={t.motions.form.fieldTitlePlaceholder}
            aria-invalid={Boolean(errors.title)}
            aria-describedby={errors.title ? "title-error" : undefined}
            {...register("title")}
          />
          <FieldError id="title-error" message={errors.title?.message} />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="description">{t.motions.form.fieldDescription}</Label>
          <Textarea
            id="description"
            rows={6}
            placeholder={t.motions.form.fieldDescriptionPlaceholder}
            aria-invalid={Boolean(errors.description)}
            aria-describedby={errors.description ? "description-error" : undefined}
            {...register("description")}
          />
          <FieldError id="description-error" message={errors.description?.message} />
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="motionType">{t.motions.form.fieldType}</Label>
            <select
              id="motionType"
              className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none dark:bg-input/30"
              {...register("motionType")}
            >
              <option value="TENANT_VOTING">{t.motions.form.fieldTypeTenant}</option>
              <option value="OWNER_VOTING">{t.motions.form.fieldTypeOwner}</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="quorumThreshold">{t.motions.form.fieldQuorum}</Label>
            <Input
              id="quorumThreshold"
              type="number"
              min={1}
              max={100}
              aria-invalid={Boolean(errors.quorumThreshold)}
              aria-describedby={errors.quorumThreshold ? "quorum-error" : undefined}
              {...register("quorumThreshold", { valueAsNumber: true })}
            />
            <FieldError id="quorum-error" message={errors.quorumThreshold?.message} />
          </div>
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="opensAt">{t.motions.form.fieldOpensAt}</Label>
            <Input
              id="opensAt"
              type="datetime-local"
              aria-invalid={Boolean(errors.opensAt)}
              {...register("opensAt")}
            />
            <FieldError id="opens-error" message={errors.opensAt?.message} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="closesAt">{t.motions.form.fieldClosesAt}</Label>
            <Input
              id="closesAt"
              type="datetime-local"
              aria-invalid={Boolean(errors.closesAt)}
              aria-describedby={errors.closesAt ? "closes-error" : undefined}
              {...register("closesAt")}
            />
            <FieldError id="closes-error" message={errors.closesAt?.message} />
          </div>
        </div>

        {/* The bylaws can only be changed through a motion, so the choice of
            what kind of change this is belongs on this form and nowhere else. */}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="amendmentKind">{t.motions.form.fieldAmendment}</Label>
          <select
            id="amendmentKind"
            className={SELECT_CLASS}
            {...register("amendmentKind")}
          >
            <option value="none">{t.motions.form.amendmentNone}</option>
            <option value="amend">{t.motions.form.amendmentAmend}</option>
            <option value="repeal">{t.motions.form.amendmentRepeal}</option>
            <option value="new">{t.motions.form.amendmentNew}</option>
          </select>
        </div>

        {touchesExistingClause ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="clauseId">{t.motions.form.fieldClause}</Label>
            <select
              id="clauseId"
              className={SELECT_CLASS}
              aria-invalid={Boolean(errors.clauseId)}
              aria-describedby={errors.clauseId ? "clause-error" : undefined}
              {...register("clauseId")}
            >
              <option value="">{t.motions.form.fieldClauseNone}</option>
              {clauseOptions?.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <FieldError id="clause-error" message={errors.clauseId?.message} />
          </div>
        ) : null}

        {amendmentKind === "repeal" ? (
          <p className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground text-pretty">
            {t.motions.form.repealNotice}
          </p>
        ) : null}

        {amendmentKind === "new" ? (
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="newClauseNumber">
                {t.motions.form.fieldNewClauseNumber}
              </Label>
              <Input
                id="newClauseNumber"
                placeholder={t.motions.form.fieldNewClauseNumberPlaceholder}
                aria-invalid={Boolean(errors.newClauseNumber)}
                aria-describedby={
                  errors.newClauseNumber ? "clause-number-error" : undefined
                }
                {...register("newClauseNumber")}
              />
              <FieldError
                id="clause-number-error"
                message={errors.newClauseNumber?.message}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="newClauseTitle">
                {t.motions.form.fieldNewClauseTitle}
              </Label>
              <Input
                id="newClauseTitle"
                placeholder={t.motions.form.fieldNewClauseTitlePlaceholder}
                aria-invalid={Boolean(errors.newClauseTitle)}
                aria-describedby={
                  errors.newClauseTitle ? "clause-title-error" : undefined
                }
                {...register("newClauseTitle")}
              />
              <FieldError
                id="clause-title-error"
                message={errors.newClauseTitle?.message}
              />
            </div>
          </div>
        ) : null}

        {needsWording ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="proposedText">{t.motions.form.fieldProposedText}</Label>
            <Textarea
              id="proposedText"
              rows={5}
              placeholder={t.motions.form.fieldProposedTextPlaceholder}
              aria-invalid={Boolean(errors.proposedText)}
              aria-describedby={errors.proposedText ? "proposed-error" : undefined}
              {...register("proposedText")}
            />
            <FieldError id="proposed-error" message={errors.proposedText?.message} />
          </div>
        ) : null}

        {create.isError ? (
          <p
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
          >
            <AlertCircle className="size-4 shrink-0" aria-hidden />
            {create.error.message}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2 border-t border-border pt-5">
          <Button
            type="button"
            variant="outline"
            disabled={create.isPending}
            onClick={submitDraft}
          >
            {t.motions.form.saveDraft}
          </Button>
          <Button type="button" disabled={create.isPending} onClick={submitPublish}>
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
              disabled={create.isPending}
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
