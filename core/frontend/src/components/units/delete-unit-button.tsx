"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormError } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import type { UnitDetail } from "@/lib/api/types";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import { useT } from "@/lib/i18n/provider";

/**
 * Removes a unit from its building.
 *
 * Switched off when the screen can already see why Core would refuse. Core also
 * refuses for an ended tenure, which this screen cannot see, so that refusal is
 * shown in the dialog in Core's own words.
 */
export function DeleteUnitButton({ unit }: { unit: UnitDetail }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const occupied = unit.occupants.length > 0 || unit.pendingInvites.length > 0;

  const remove = useMutation({
    mutationFn: () => api.deleteUnit(unit.id),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: queryKeys.unit(unit.id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.units });
      queryClient.invalidateQueries({ queryKey: queryKeys.estate });
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
      router.replace(routes.units);
    },
  });

  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        variant="outline"
        size="sm"
        disabled={occupied}
        onClick={() => {
          remove.reset();
          setOpen(true);
        }}
      >
        <Trash2 aria-hidden />
        {t.units.deleteUnit}
      </Button>
      {occupied ? (
        <p className="text-xs text-muted-foreground">{t.units.deleteUnitOccupied}</p>
      ) : null}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.units.deleteUnitTitle}</DialogTitle>
            <DialogDescription>
              {fill(t.units.deleteUnitDescription, { unit: unit.unitNumber })}
            </DialogDescription>
          </DialogHeader>

          {remove.isError ? <FormError>{remove.error.message}</FormError> : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              loading={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending ? t.units.deleteUnitWorking : t.units.deleteUnit}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
