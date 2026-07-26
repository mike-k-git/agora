"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AlertCircle, ArrowLeft } from "lucide-react";

import { PageContainer, PageHeader } from "@/components/page-header";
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
import { api, queryKeys } from "@/lib/api/client";
import {
  createMotionFormSchema,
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

export default function NewMotionPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Reading the clock is impure, so the default window is computed once in a
  // lazy state initialiser rather than on every render.
  const [defaultWindow] = useState(() => ({
    opensAt: toDateTimeLocalValue(new Date(Date.now() + DAY)),
    closesAt: toDateTimeLocalValue(new Date(Date.now() + 8 * DAY)),
  }));

  const { data: clauseOptions } = useQuery({
    queryKey: queryKeys.clauseOptions,
    queryFn: api.getClauseOptions,
  });

  const {
    register,
    handleSubmit,
    control,
    getValues,
    formState: { errors },
  } = useForm<CreateMotionFormValues>({
    resolver: zodResolver(createMotionFormSchema),
    defaultValues: {
      title: "",
      description: "",
      motionType: "TENANT_VOTING",
      quorumThreshold: 50,
      opensAt: defaultWindow.opensAt,
      closesAt: defaultWindow.closesAt,
      clauseId: "",
      proposedText: "",
    },
  });

  // `useWatch` instead of `watch()` — the latter returns a function the React
  // Compiler cannot memoize, which disables optimisation for the whole page.
  const selectedClauseId = useWatch({ control, name: "clauseId" });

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
        motionType: values.motionType,
        quorumThreshold: values.quorumThreshold,
        opensAt: new Date(values.opensAt).toISOString(),
        closesAt: new Date(values.closesAt).toISOString(),
        clauseId: values.clauseId || null,
        proposedText: values.clauseId ? values.proposedText : null,
        publish,
      }),
    onSuccess: (motion) => {
      queryClient.invalidateQueries({ queryKey: ["motions"] });
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminOverview });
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

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="clauseId">
            {t.motions.form.fieldClause}
            <span className="text-xs font-normal text-muted-foreground">
              {t.common.optional}
            </span>
          </Label>
          <select
            id="clauseId"
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none dark:bg-input/30"
            {...register("clauseId")}
          >
            <option value="">{t.motions.form.fieldClauseNone}</option>
            {clauseOptions?.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        {selectedClauseId ? (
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
