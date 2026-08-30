"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Check, Copy, UserMinus, UserPlus } from "lucide-react";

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
import type {
  ResidentAdded,
  ResidentRole,
  UnitDetail,
  UnitOccupant,
} from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { inviteResidentSchema, type InviteResidentValues } from "@/lib/schemas/resident";
import { routes } from "@/lib/routes";
import { fill, t } from "@/lib/i18n";

const COPY = {
  owner: {
    label: t.residents.owner,
    invite: t.residents.inviteOwner,
    remove: t.residents.removeOwner,
    removeDescription: t.residents.removeDescriptionOwner,
    empty: t.residents.noOwner,
  },
  tenant: {
    label: t.residents.tenant,
    invite: t.residents.inviteTenant,
    remove: t.residents.removeTenant,
    removeDescription: t.residents.removeDescriptionTenant,
    empty: t.residents.noTenant,
  },
} as const;

/**
 * The claim link, built where the origin is known.
 *
 * Core mints the credential and sends nothing — it has no mailer — so the link
 * exists only here, on the screen of the administrator who created it, and only
 * this once.
 */
function claimUrl(token: string): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}${routes.welcome}?invite=${encodeURIComponent(token)}`;
}

/** The link, with a copy button. Shown once and never retrievable again. */
function ClaimLink({ token }: { token: string }) {
  const [copied, setCopied] = useState(false);
  const url = claimUrl(token);

  return (
    <div className="flex flex-col gap-2">
      <code className="block overflow-x-auto rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs break-all">
        {url}
      </code>
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => setCopied(true));
        }}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? t.residents.inviteCopied : t.residents.inviteCopy}
      </Button>
    </div>
  );
}

/**
 * One seat of a unit — its owner or its tenant — with the two things
 * administration can do to it.
 *
 * There is no "assign": nobody is placed in a building by somebody else's
 * click. An administrator creates an invitation, hands over the link, and the
 * person accepts it under their own account. That is also the only path Core
 * can perform — assigning directly needs a user id that no endpoint will give
 * out for an email address.
 */
export function ResidentSeat({
  unit,
  role,
}: {
  unit: UnitDetail;
  role: ResidentRole;
}) {
  const queryClient = useQueryClient();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removing, setRemoving] = useState<UnitOccupant | null>(null);
  const [added, setAdded] = useState<ResidentAdded | null>(null);

  const copy = COPY[role];
  const occupants = unit.occupants.filter((occupant) => occupant.role === role);
  const pending = unit.pendingInvites.filter((invite) => invite.role === role);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<InviteResidentValues>({
    resolver: zodResolver(inviteResidentSchema),
    defaultValues: { email: "" },
  });

  function onChanged() {
    queryClient.invalidateQueries({ queryKey: queryKeys.resident(unit.id) });
    queryClient.invalidateQueries({ queryKey: ["residents"] });
    // The register feeds the roster of every vote, and a change to it is
    // announced to the building, so both the dashboard and the bell go stale.
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
  }

  const add = useMutation({
    mutationFn: (values: InviteResidentValues) =>
      api.addResident(unit.id, role, values.email),
    onSuccess: (result) => {
      // The dialog stays open and changes what it shows. An invitation's token
      // is returned once, so closing on success would throw away the only copy
      // of it; an assignment has nothing to hand over but still has to say that
      // it seated somebody rather than sending them a link.
      setAdded(result);
      reset();
      onChanged();
    },
  });

  const revoke = useMutation({
    mutationFn: (inviteId: string) => api.revokeInvite(unit.id, inviteId),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.resident(unit.id), updated);
      onChanged();
    },
  });

  const remove = useMutation({
    mutationFn: (membershipId: string) => api.endMembership(unit.id, membershipId),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.resident(unit.id), updated);
      onChanged();
      setRemoving(null);
    },
  });

  function closeInvite() {
    setInviteOpen(false);
    setAdded(null);
    add.reset();
  }

  return (
    <div className="border-b border-border px-4 py-3 last:border-b-0">
      <div className="flex flex-wrap items-start gap-3">
        <span className="w-16 shrink-0 pt-1.5 text-xs text-muted-foreground">
          {copy.label}
        </span>

        {/* A list, not a name: a unit can hold more than one active membership
            of a role upstream, and a second owner has to be visible to be
            removable. */}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {occupants.length === 0 ? (
            <span className="pt-1 text-sm text-muted-foreground">{copy.empty}</span>
          ) : (
            occupants.map((occupant) => (
              <div key={occupant.membershipId} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm">
                  {occupant.email ?? t.common.notAvailable}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setRemoving(occupant)}
                >
                  <UserMinus aria-hidden />
                  {copy.remove}
                </Button>
              </div>
            ))
          )}
        </div>

        <Button variant="outline" size="sm" onClick={() => setInviteOpen(true)}>
          <UserPlus aria-hidden />
          {copy.invite}
        </Button>
      </div>

      {pending.map((entry) => (
        <div
          key={entry.inviteId}
          className="mt-2 flex flex-wrap items-center gap-2 pl-16 text-xs text-muted-foreground"
        >
          <span className="rounded-full bg-muted px-2 py-0.5">
            {t.residents.invitePending}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {fill(t.residents.invitePendingHint, { email: entry.email })}
          </span>
          <Button
            variant="ghost"
            size="sm"
            loading={revoke.isPending}
            onClick={() => revoke.mutate(entry.inviteId)}
          >
            {t.residents.inviteRevoke}
          </Button>
        </div>
      ))}

      {revoke.isError ? (
        <FormError className="mt-2 pl-16">{revoke.error.message}</FormError>
      ) : null}

      <Dialog
        open={inviteOpen}
        onOpenChange={(next) => (next ? setInviteOpen(true) : closeInvite())}
      >
        <DialogContent>
          {added?.outcome === "assigned" ? (
            <>
              <DialogHeader>
                <DialogTitle>{t.residents.assignedTitle}</DialogTitle>
                <DialogDescription>
                  {fill(t.residents.assignedWho, {
                    email: added.occupant.email ?? t.common.notAvailable,
                    role: copy.label.toLowerCase(),
                    unit: unit.unitNumber,
                  })}
                </DialogDescription>
              </DialogHeader>

              <DialogFooter>
                <Button onClick={closeInvite}>{t.residents.inviteDone}</Button>
              </DialogFooter>
            </>
          ) : added?.outcome === "invited" ? (
            <>
              <DialogHeader>
                <DialogTitle>{t.residents.inviteCreatedTitle}</DialogTitle>
                <DialogDescription>
                  {fill(t.residents.inviteCreatedFor, {
                    email: added.invite.email,
                    role: copy.label.toLowerCase(),
                  })}{" "}
                  {fill(t.residents.inviteExpires, {
                    date: formatDate(added.invite.expiresAt),
                  })}
                </DialogDescription>
              </DialogHeader>

              <ClaimLink token={added.claimToken} />

              <p className="text-xs text-destructive text-pretty">
                {t.residents.inviteLinkWarning}
              </p>

              <DialogFooter>
                <Button onClick={closeInvite}>{t.residents.inviteDone}</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{t.residents.inviteTitle}</DialogTitle>
                <DialogDescription>{t.residents.inviteDescription}</DialogDescription>
              </DialogHeader>

              <form
                id={`invite-${role}`}
                noValidate
                onSubmit={handleSubmit((values) => add.mutate(values))}
                className="flex flex-col gap-1.5"
              >
                <FormInput
                  label={t.residents.inviteEmail}
                  type="email"
                  placeholder={t.residents.inviteEmailPlaceholder}
                  error={errors.email?.message}
                  {...register("email")}
                />
                {add.isError ? <FormError>{add.error.message}</FormError> : null}
              </form>

              <DialogFooter>
                <Button variant="outline" onClick={closeInvite}>
                  {t.common.cancel}
                </Button>
                <Button
                  type="submit"
                  form={`invite-${role}`}
                  loading={add.isPending}
                >
                  {add.isPending ? t.common.saving : t.residents.inviteConfirm}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={removing !== null}
        onOpenChange={(next) => (next ? null : setRemoving(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.residents.removeTitle}</DialogTitle>
            <DialogDescription>
              {removing
                ? fill(t.residents.removeWho, {
                    who: removing.email ?? t.common.notAvailable,
                  })
                : null}{" "}
              {copy.removeDescription}
            </DialogDescription>
          </DialogHeader>

          {remove.isError ? <FormError>{remove.error.message}</FormError> : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              loading={remove.isPending}
              onClick={() => removing && remove.mutate(removing.membershipId)}
            >
              {t.residents.removeConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
