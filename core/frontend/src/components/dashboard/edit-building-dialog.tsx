"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormError, FormInput } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import type { EstateSummary } from "@/lib/api/types";
import { updateBuildingSchema, type UpdateBuildingValues } from "@/lib/schemas/resident";
import { t } from "@/lib/i18n";

/**
 * Renames a building, or corrects where it is.
 *
 * On the card that already shows both, because that is where somebody notices
 * the name is wrong. A building has exactly two editable facts, which is not
 * enough to earn a settings page of its own.
 *
 * An emptied address is sent as null rather than as "", so clearing a wrong
 * address actually clears it — Core's column is nullable, and an empty string
 * would be a different and worse value.
 */
export function EditBuildingDialog({ building }: { building: EstateSummary }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<UpdateBuildingValues>({
    resolver: zodResolver(updateBuildingSchema),
    values: {
      orgId: building.org.id,
      name: building.org.name,
      address: building.address ?? "",
    },
  });

  const save = useMutation({
    mutationFn: (values: UpdateBuildingValues) =>
      api.updateBuilding({
        orgId: values.orgId,
        name: values.name,
        address: values.address?.trim() ? values.address : null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.estate });
      // The name is in the session too — the switcher and every building label
      // read it from there, so that has to be re-read as well.
      queryClient.invalidateQueries({ queryKey: queryKeys.session });
      setOpen(false);
    },
  });

  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <Pencil aria-hidden />
        {t.dashboard.estateEdit}
      </Button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            reset();
            save.reset();
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.dashboard.estateEditTitle}</DialogTitle>
            <DialogDescription>{t.dashboard.estateEditDescription}</DialogDescription>
          </DialogHeader>

          <form
            id="edit-building"
            noValidate
            onSubmit={handleSubmit((values) => save.mutate(values))}
            className="flex flex-col gap-4"
          >
            <FormInput
              label={t.dashboard.estateName}
              error={errors.name?.message}
              {...register("name")}
            />
            <FormInput
              label={t.dashboard.estateAddress}
              description={t.dashboard.estateAddressHint}
              error={errors.address?.message}
              {...register("address")}
            />
            {save.isError ? <FormError>{save.error.message}</FormError> : null}
          </form>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button type="submit" form="edit-building" loading={save.isPending}>
              {save.isPending ? t.common.saving : t.common.save}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
