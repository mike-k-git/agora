"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus } from "lucide-react";

import { BuildingSelect, useTargetOrg } from "@/components/building-select";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormError, FormField, FormInput } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import { createUnitSchema, type CreateUnitValues } from "@/lib/schemas/resident";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

/**
 * Adds a unit to a building.
 *
 * The building is asked for only when the answer is genuinely open — the
 * directory can span every building the viewer administers, and a unit has to
 * belong to one of them in particular. With a single building selected the
 * question has one possible answer and is not put.
 */
export function AddUnitDialog() {
  const t = useT();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { defaultOrgId, mustChoose } = useTargetOrg();

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useLocalizedForm<CreateUnitValues>({
    resolver: zodResolver(createUnitSchema(t)),
    defaultValues: { orgId: defaultOrgId, number: "", name: "" },
  });

  const create = useMutation({
    mutationFn: (values: CreateUnitValues) => api.createUnit(values),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.units });
      // The register feeds the roster of every vote, and adding to it is
      // announced to the building.
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
      reset({ orgId: defaultOrgId, number: "", name: "" });
      setOpen(false);
    },
  });

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus aria-hidden />
        {t.units.addUnit}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.units.addUnitTitle}</DialogTitle>
            <DialogDescription>{t.units.addUnitDescription}</DialogDescription>
          </DialogHeader>

          <form
            id="add-unit"
            noValidate
            onSubmit={handleSubmit((values) => create.mutate(values))}
            className="flex flex-col gap-4"
          >
            {mustChoose ? (
              <FormField label={t.organization.field} error={errors.orgId?.message}>
                {(control) => <BuildingSelect {...register("orgId")} {...control} />}
              </FormField>
            ) : null}

            <FormInput
              label={t.units.unitNumber}
              placeholder={t.units.unitNumberPlaceholder}
              description={t.units.unitNumberHint}
              error={errors.number?.message}
              {...register("number")}
            />

            <FormInput
              label={t.units.unitName}
              placeholder={t.units.unitNamePlaceholder}
              error={errors.name?.message}
              {...register("name")}
            />

            {create.isError ? <FormError>{create.error.message}</FormError> : null}
          </form>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button type="submit" form="add-unit" loading={create.isPending}>
              {create.isPending ? t.common.saving : t.units.addUnitConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
