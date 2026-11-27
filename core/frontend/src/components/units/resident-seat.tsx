"use client";

import { Fragment, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { invalidateAfterResidentChange } from "@/lib/api/unit-cache";
import type {
  ResidentAdded,
  ResidentRole,
  UnitDetail,
  UnitOccupant,
} from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { claimUrl } from "@/lib/invites";
import { inviteResidentSchema, type InviteResidentValues } from "@/lib/schemas/resident";
import { fill } from "@/lib/i18n";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

/** Outlined so it reads as a button, red because it takes someone away. */
const REMOVING = "text-destructive hover:text-destructive";

const seatCopy = (t: Dictionary) => ({
  owner: {
    label: t.units.owner,
    inline: t.units.ownerInline,
    invite: t.units.inviteOwner,
    remove: t.units.removeOwner,
    removeDescription: t.units.removeDescriptionOwner,
    empty: t.units.noOwner,
  },
  tenant: {
    label: t.units.tenant,
    inline: t.units.tenantInline,
    invite: t.units.inviteTenant,
    remove: t.units.removeTenant,
    removeDescription: t.units.removeDescriptionTenant,
    empty: t.units.noTenant,
  },
}) as const;

/**
 * The claim link, built where the origin is known.
 *
 * Core mints the credential and sends nothing — it has no mailer — so the link
 * exists only here, on the screen of the administrator who created it, and only
 * this once.
 */
/** The link, with a copy button. Shown once and never retrievable again. */
function ClaimLink({ token }: { token: string }) {
  const t = useT();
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
        {copied ? t.units.inviteCopied : t.units.inviteCopy}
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
  const t = useT();
  const queryClient = useQueryClient();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removing, setRemoving] = useState<UnitOccupant | null>(null);
  const [added, setAdded] = useState<ResidentAdded | null>(null);

  const copy = seatCopy(t)[role];
  const occupants = unit.occupants.filter((occupant) => occupant.role === role);
  const pending = unit.pendingInvites.filter((invite) => invite.role === role);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useLocalizedForm<InviteResidentValues>({
    resolver: zodResolver(inviteResidentSchema(t)),
    defaultValues: { email: "" },
  });

  function onChanged() {
    invalidateAfterResidentChange(queryClient, unit.id);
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
      queryClient.setQueryData(queryKeys.unit(unit.id), updated);
      onChanged();
    },
  });

  const remove = useMutation({
    mutationFn: (membershipId: string) => api.endMembership(unit.id, membershipId),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.unit(unit.id), updated);
      onChanged();
      setRemoving(null);
    },
  });

  function closeInvite() {
    setInviteOpen(false);
    setAdded(null);
    add.reset();
  }

  const inviteButton = (
    <Button
      variant="outline"
      size="sm"
      className="@lg:col-start-4 @lg:row-start-1"
      aria-label={copy.invite}
      onClick={() => setInviteOpen(true)}
    >
      <UserPlus aria-hidden />
      {t.units.inviteShort}
    </Button>
  );

  const removeUserButton = (occupant: UnitOccupant) => (
    <Button
      variant="outline"
      size="sm"
      className={`@lg:col-start-3 ${REMOVING}`}
      aria-label={copy.remove}
      onClick={() => setRemoving(occupant)}
    >
      <UserMinus aria-hidden />
      {t.units.removeShort}
    </Button>
  );

  return (
    <div className="@container border-b border-border px-4 py-3 last:border-b-0">
      {/* Narrow: the address gets the whole width, and the buttons sit under it on
          the right, side by side; each Remove stays under its person. Wide: one
          line, role, address, Remove, Invite, in fixed columns, so the buttons
          line up between the Owner and Tenant rows. A long address ends in "…". */}
      <div className="grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 @lg:grid-cols-[5rem_minmax(0,1fr)_auto_auto] @lg:gap-y-2">
        <span className="col-start-1 row-start-1 self-start pt-1.5 text-xs text-muted-foreground">
          {copy.label}
        </span>

        {/* A list, not a name: a unit can hold more than one active membership
            of a role upstream, and a second owner has to be visible to be
            removable. */}
        {occupants.length === 0 ? (
          <span className="col-start-2 pt-1 text-sm text-muted-foreground">{copy.empty}</span>
        ) : null}
        {occupants.map((occupant, index) => (
          <Fragment key={occupant.membershipId}>
            <span
              className="col-start-2 min-w-0 truncate pt-1 text-sm @lg:pt-0"
              title={occupant.email ?? undefined}
            >
              {occupant.email ?? t.common.notAvailable}
            </span>
            <div className="col-start-2 flex flex-wrap justify-end gap-2 @lg:contents">
              {removeUserButton(occupant)}
              {index === occupants.length - 1 ? inviteButton : null}
            </div>
          </Fragment>
        ))}
        {occupants.length === 0 ? (
          <div className="col-start-2 flex justify-end @lg:contents">{inviteButton}</div>
        ) : null}
      </div>

      {pending.map((entry) => (
        <div
          key={entry.inviteId}
          className="mt-2 flex flex-wrap items-center gap-2 pl-23 text-xs text-muted-foreground"
        >
          <span className="rounded-full bg-muted px-2 py-0.5">
            {t.units.invitePending}
          </span>
          <span className="min-w-32 flex-1 truncate">
            {fill(t.units.invitePendingHint, { email: entry.email })}
          </span>
          <Button
            variant="outline"
            size="sm"
            className={REMOVING}
            loading={revoke.isPending}
            onClick={() => revoke.mutate(entry.inviteId)}
          >
            {t.units.inviteRevoke}
          </Button>
        </div>
      ))}

      {revoke.isError ? (
        <FormError className="mt-2 pl-23">{revoke.error.message}</FormError>
      ) : null}

      <Dialog
        open={inviteOpen}
        onOpenChange={(next) => (next ? setInviteOpen(true) : closeInvite())}
      >
        <DialogContent>
          {added?.outcome === "assigned" ? (
            <>
              <DialogHeader>
                <DialogTitle>{t.units.assignedTitle}</DialogTitle>
                <DialogDescription>
                  {fill(t.units.assignedWho, {
                    email: added.occupant.email ?? t.common.notAvailable,
                    role: copy.inline,
                    unit: unit.unitNumber,
                  })}
                </DialogDescription>
              </DialogHeader>

              <DialogFooter>
                <Button onClick={closeInvite}>{t.units.inviteDone}</Button>
              </DialogFooter>
            </>
          ) : added?.outcome === "invited" ? (
            <>
              <DialogHeader>
                <DialogTitle>{t.units.inviteCreatedTitle}</DialogTitle>
                <DialogDescription>
                  {fill(t.units.inviteCreatedFor, {
                    email: added.invite.email,
                    role: copy.inline,
                  })}{" "}
                  {fill(t.units.inviteExpires, {
                    date: formatDate(added.invite.expiresAt, t),
                  })}
                </DialogDescription>
              </DialogHeader>

              <ClaimLink token={added.claimToken} />

              <p className="text-xs text-destructive text-pretty">
                {t.units.inviteLinkWarning}
              </p>

              <DialogFooter>
                <Button onClick={closeInvite}>{t.units.inviteDone}</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{t.units.inviteTitle}</DialogTitle>
                <DialogDescription>{t.units.inviteDescription}</DialogDescription>
              </DialogHeader>

              <form
                id={`invite-${role}`}
                noValidate
                onSubmit={handleSubmit((values) => add.mutate(values))}
                className="flex flex-col gap-1.5"
              >
                <FormInput
                  label={t.units.inviteEmail}
                  type="email"
                  placeholder={t.units.inviteEmailPlaceholder}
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
                  {add.isPending ? t.common.saving : t.units.inviteConfirm}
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
            <DialogTitle>{t.units.removeTitle}</DialogTitle>
            <DialogDescription>
              {removing
                ? fill(t.units.removeWho, {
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
              {t.units.removeConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
