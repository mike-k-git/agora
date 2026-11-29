"use client";

import { useRef } from "react";
import { zodResolver } from "@hookform/resolvers/zod";

import { BuildingSelect } from "@/components/building-select";
import { Button } from "@/components/ui/button";
import {
  FormField,
  FormInput,
  FormSelect,
  FormTextarea,
} from "@/components/ui/form-field";
import {
  motionDraftFormSchema,
  passingConsequence,
  type MotionDraftFormValues,
  type PassingConsequence,
} from "@/lib/schemas/motion-draft";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

const voteTypeOptions = (t: Dictionary) => [
  { value: "TENANT_VOTING", label: t.motions.form.fieldTypeTenant },
  { value: "OWNER_VOTING", label: t.motions.form.fieldTypeOwner },
] as const;

const consequenceText = (t: Dictionary): Record<PassingConsequence, string> => ({
  belowHalf: t.motions.form.passingBelowHalf,
  tie: t.motions.form.passingTie,
  majority: t.motions.form.passingMajority,
  unanimous: t.motions.form.passingUnanimous,
});

/**
 * The fields of a draft, for creating one and for editing one.
 *
 * The starting values are fixed when it mounts, so reading a motion back after a
 * failed save refreshes the page around the form and keeps what was typed.
 *
 * One write at a time. The button turns off only after a render, and validation
 * is asynchronous, so a double click reaches here twice. A second create would
 * be a second draft, with no way to tell them apart.
 */
export function MotionDraftForm({
  initialValues,
  askForBuilding,
  pending,
  submitLabel,
  onSubmit,
  children,
}: {
  initialValues: MotionDraftFormValues;
  askForBuilding: boolean;
  pending: boolean;
  submitLabel: string;
  /** Resolves when the write has finished, however it ended. */
  onSubmit: (values: MotionDraftFormValues) => Promise<unknown>;
  /** Whatever the page has to say about the last attempt. */
  children?: React.ReactNode;
}) {
  const t = useT();
  const writing = useRef(false);

  async function submit(values: MotionDraftFormValues) {
    if (writing.current) return;
    writing.current = true;
    try {
      await onSubmit(values);
    } finally {
      writing.current = false;
    }
  }

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useLocalizedForm<MotionDraftFormValues>({
    resolver: zodResolver(motionDraftFormSchema(t)),
    defaultValues: initialValues,
  });

  // The rule is always there; what it means for the value typed follows it, live.
  const consequence = passingConsequence(watch("passingPercent") ?? "");
  const passingHint = consequence
    ? `${t.motions.form.fieldPassingRule} ${consequenceText(t)[consequence]}`
    : t.motions.form.fieldPassingRule;

  return (
    <form
      className="mt-6 flex flex-col gap-5"
      noValidate
      onSubmit={(event) => void handleSubmit(submit)(event)}
    >
      {askForBuilding ? (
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

      <FormSelect
        label={t.motions.form.fieldType}
        options={voteTypeOptions(t)}
        {...register("voteType")}
      />

      <div className="grid gap-5 sm:grid-cols-2">
        <FormInput
          label={t.motions.form.fieldQuorum}
          inputMode="decimal"
          error={errors.quorumPercent?.message}
          {...register("quorumPercent")}
        />
        <FormInput
          label={t.motions.form.fieldPassing}
          inputMode="decimal"
          description={passingHint}
          error={errors.passingPercent?.message}
          {...register("passingPercent")}
        />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <FormInput
          label={t.motions.form.fieldOpensAt}
          type="datetime-local"
          description={t.motions.form.fieldOpensAtHint}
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

      {children}

      <div className="flex flex-wrap gap-2 border-t border-border pt-5">
        <Button type="submit" loading={pending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
