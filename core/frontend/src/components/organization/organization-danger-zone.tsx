"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Info, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormError, FormInput } from "@/components/ui/form-field";
import { ApiClientError, api, queryKeys } from "@/lib/api/client";
import { refreshAccess } from "@/lib/auth/client-actions";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import {
  isDeletionConfirmed,
  type OrganizationSettingsView,
} from "@/lib/schemas/organization-settings";
import { useT } from "@/lib/i18n/provider";

/**
 * The bottom of the page, set apart the way GitHub sets it apart.
 *
 * Whether a building can be deleted is Core's rule (#389, RFC "Organization
 * deletion"): only an empty shell, one that never had a membership, holds no
 * proposal or clause, and has no motion past draft. Memberships are never
 * deleted, so a building that ever had a resident stays.
 *
 * The page says that rule before anyone tries, and holds the button back in the
 * one case it can see for itself: residents in the building now. Everything else
 * (former residents, proposals, motions) only Core knows, so the request is still
 * sent and Core decides. Its refusal, a 409, is that same rule, so it is shown as
 * an explanation in the page's language rather than as a failure.
 *
 * A date in the answer means the deletion is waiting, and the page then shows the
 * status screen. No date means the building is already gone.
 */
export function OrganizationDangerZone({
  organization,
}: {
  organization: OrganizationSettingsView;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");

  // The page has read this already (same key), so it costs no request.
  const { data: estate } = useQuery({ queryKey: queryKeys.estate, queryFn: api.getEstate });
  const hasResidents =
    (estate?.find((building) => building.org.id === organization.orgId)?.residents ?? 0) > 0;

  const remove = useMutation({
    mutationFn: () => api.deleteOrganization(organization.orgId),
    onSuccess: async ({ scheduledDeletionAt }) => {
      if (scheduledDeletionAt !== null) {
        queryClient.invalidateQueries({ queryKey: queryKeys.estate });
        setOpen(false);
        return;
      }

      // Gone now, so the session must stop naming it. The proxy then sends an
      // account with no other building to the welcome page.
      await refreshAccess();
      queryClient.clear();
      router.replace(routes.dashboard);
      router.refresh();
    },
  });
  const refused = remove.error instanceof ApiClientError && remove.error.status === 409;

  return (
    <Card variant="destructive" padding="lg" className="flex flex-col items-start gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">{t.organizationSettings.deleteHeading}</h3>
        <p className="text-sm text-pretty">{t.organizationSettings.deleteWarning}</p>
      </div>

      {hasResidents ? (
        <p id="delete-blocked" className="text-sm font-medium text-pretty">
          {t.organizationSettings.deleteBlockedResidents}
        </p>
      ) : null}

      <Button
        variant="destructive"
        size="sm"
        disabled={hasResidents}
        aria-describedby={hasResidents ? "delete-blocked" : undefined}
        onClick={() => {
          setTyped("");
          remove.reset();
          setOpen(true);
        }}
      >
        <Trash2 aria-hidden />
        {t.organizationSettings.deleteAction}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {fill(t.organizationSettings.deleteDialogTitle, { name: organization.name })}
            </DialogTitle>
            <DialogDescription>{t.organizationSettings.deleteDialogBody}</DialogDescription>
          </DialogHeader>

          <FormInput
            label={t.organizationSettings.deleteConfirmLabel}
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />

          {refused ? (
            <Card variant="subtle" role="status" className="flex flex-row items-start gap-2.5 text-sm">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p className="text-pretty">{t.organizationSettings.deleteRefused}</p>
            </Card>
          ) : remove.isError ? (
            <FormError>{remove.error.message}</FormError>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={refused || !isDeletionConfirmed(typed, organization.name)}
              loading={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending
                ? t.organizationSettings.deleteWorking
                : t.organizationSettings.deleteConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
