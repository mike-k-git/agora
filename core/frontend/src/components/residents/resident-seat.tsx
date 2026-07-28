"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { UserMinus, UserPlus } from "lucide-react";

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
import { api, queryKeys } from "@/lib/api/client";
import type { ResidentRole, UnitDetail } from "@/lib/api/types";
import { assignResidentSchema, type AssignResidentValues } from "@/lib/schemas/resident";
import { t } from "@/lib/i18n";

const COPY = {
  owner: {
    label: t.residents.owner,
    assign: t.residents.assignOwner,
    replace: t.residents.replaceOwner,
    remove: t.residents.removeOwner,
    removeDescription: t.residents.removeDescriptionOwner,
    empty: t.residents.noOwner,
  },
  tenant: {
    label: t.residents.tenant,
    assign: t.residents.assignTenant,
    replace: t.residents.replaceTenant,
    remove: t.residents.removeTenant,
    removeDescription: t.residents.removeDescriptionTenant,
    empty: t.residents.noTenant,
  },
} as const;

/**
 * One seat of a unit — its owner or its tenant — with the two things
 * administration can do to it.
 *
 * Assignment is by email against an existing account. There is no "create a
 * resident" here on purpose: an account is something a person makes for
 * themselves, and the invitation flow that bridges the two needs a backend that
 * can send mail.
 */
export function ResidentSeat({
  unit,
  role,
}: {
  unit: UnitDetail;
  role: ResidentRole;
}) {
  const queryClient = useQueryClient();
  const [assignOpen, setAssignOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);

  const copy = COPY[role];
  const holder = role === "owner" ? unit.ownerName : unit.tenantName;

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<AssignResidentValues>({
    resolver: zodResolver(assignResidentSchema),
    defaultValues: { email: "" },
  });

  function onChanged(updated: UnitDetail) {
    queryClient.setQueryData(queryKeys.resident(unit.id), updated);
    queryClient.invalidateQueries({ queryKey: ["residents"] });
    // The register feeds the roster of every vote, and a change to it is
    // announced to the building, so both the dashboard and the bell go stale.
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
  }

  const assign = useMutation({
    mutationFn: (values: AssignResidentValues) =>
      api.assignResident(unit.id, role, values.email),
    onSuccess: (updated) => {
      onChanged(updated);
      reset();
      setAssignOpen(false);
    },
  });

  const remove = useMutation({
    mutationFn: () => api.removeResident(unit.id, role),
    onSuccess: (updated) => {
      onChanged(updated);
      setRemoveOpen(false);
    },
  });

  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 last:border-b-0">
      <span className="w-16 shrink-0 text-xs text-muted-foreground">{copy.label}</span>

      <span className="min-w-0 flex-1 truncate text-sm">
        {holder ?? <span className="text-muted-foreground">{copy.empty}</span>}
      </span>

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => setAssignOpen(true)}>
          <UserPlus aria-hidden />
          {holder ? copy.replace : copy.assign}
        </Button>
        {holder ? (
          <Button variant="ghost" size="sm" onClick={() => setRemoveOpen(true)}>
            <UserMinus aria-hidden />
            {copy.remove}
          </Button>
        ) : null}
      </div>

      <Dialog open={assignOpen} onOpenChange={setAssignOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.residents.assignTitle}</DialogTitle>
            <DialogDescription>{t.residents.assignDescription}</DialogDescription>
          </DialogHeader>

          <form
            id={`assign-${role}`}
            noValidate
            onSubmit={handleSubmit((values) => assign.mutate(values))}
            className="flex flex-col gap-1.5"
          >
            <Label htmlFor={`assign-email-${role}`}>{t.residents.assignEmail}</Label>
            <Input
              id={`assign-email-${role}`}
              type="email"
              placeholder={t.residents.assignEmailPlaceholder}
              aria-invalid={Boolean(errors.email)}
              {...register("email")}
            />
            {errors.email ? (
              <p className="text-xs text-destructive">{errors.email.message}</p>
            ) : null}
            {assign.isError ? (
              <p role="alert" className="text-sm text-destructive text-pretty">
                {assign.error.message}
              </p>
            ) : null}
          </form>

          <DialogFooter>
            <Button variant="outline" onClick={() => setAssignOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              type="submit"
              form={`assign-${role}`}
              disabled={assign.isPending}
            >
              {assign.isPending ? t.common.saving : t.residents.assignConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.residents.removeTitle}</DialogTitle>
            <DialogDescription>{copy.removeDescription}</DialogDescription>
          </DialogHeader>

          {remove.isError ? (
            <p role="alert" className="text-sm text-destructive text-pretty">
              {remove.error.message}
            </p>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {t.residents.removeConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
