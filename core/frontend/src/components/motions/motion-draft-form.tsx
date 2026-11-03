"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { BuildingSelect } from "@/components/building-select";
import { Button } from "@/components/ui/button";
import {
  FormField,
  FormInput,
  FormSelect,
  FormTextarea,
} from "@/components/ui/form-field";
import { t } from "@/lib/i18n";
import {
  motionDraftFormSchema,
  type MotionDraftFormValues,
} from "@/lib/schemas/motion-draft";

const VOTE_TYPE_OPTIONS = [
  { value: "TENANT_VOTING", label: t.motions.form.fieldTypeTenant },
  { value: "OWNER_VOTING", label: t.motions.form.fieldTypeOwner },
] as const;

/**
 * The fields of a draft, for creating one and for editing one.
 *
 * The starting values are fixed when it mounts, so reading a motion back after a
 * failed save refreshes the page around the form and keeps what was typed.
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
  onSubmit: (values: MotionDraftFormValues) => void;
  /** Whatever the page has to say about the last attempt. */
  children?: React.ReactNode;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<MotionDraftFormValues>({
    resolver: zodResolver(motionDraftFormSchema),
    defaultValues: initialValues,
  });

  return (
    <form
      className="mt-6 flex flex-col gap-5"
      noValidate
      onSubmit={handleSubmit(onSubmit)}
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
        options={VOTE_TYPE_OPTIONS}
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
          description={t.motions.form.fieldPassingHint}
          error={errors.passingPercent?.message}
          {...register("passingPercent")}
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

      {children}

      <div className="flex flex-wrap gap-2 border-t border-border pt-5">
        <Button type="submit" loading={pending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
