"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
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
import { refreshAccess } from "@/lib/auth/client-actions";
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
  const router = useRouter();
  const [open, setOpen] = useState(false);
  /** Saved upstream, but the session could not be re-read to show it. */
  const [stale, setStale] = useState<string | null>(null);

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
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.estate });

      // The switcher, the page headings and every building label read the name
      // from the session, which is a cookie written at sign-in — not from a
      // query. So a new one has to be issued, and the server tree re-rendered
      // with it, or the rename is visible on this card and nowhere else.
      //
      // Called directly rather than left to `SessionRefresh`: this is a change
      // we just made, not one to be discovered on the next visit.
      const refreshed = await refreshAccess();
      router.refresh();

      // The building was renamed either way — the write already happened. What
      // failed is re-reading the session, which is what carries the name to the
      // rest of the app, so the dialog stays open and says so instead of
      // closing on a screen that still shows the old one.
      if (!refreshed.ok) {
        setStale(refreshed.message ?? null);
        return;
      }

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
            setStale(null);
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
            {stale ? (
              <FormError>
                {t.dashboard.estateSavedNotShown} {stale}
              </FormError>
            ) : null}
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
