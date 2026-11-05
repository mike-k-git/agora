"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";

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
import { api, queryKeys } from "@/lib/api/client";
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
 * This is only the trigger. Whether a building can be deleted, and when, is
 * Core's rule, so a refusal is shown in Core's own words and nothing here checks
 * motions or owners. A date in the answer means the deletion is waiting, and the
 * page then shows the status screen. No date means the building is already gone.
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

  return (
    <Card variant="destructive" padding="lg" className="flex flex-col items-start gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">{t.organizationSettings.deleteHeading}</h3>
        <p className="text-sm text-pretty">{t.organizationSettings.deleteWarning}</p>
      </div>

      <Button
        variant="destructive"
        size="sm"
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

          {remove.isError ? <FormError>{remove.error.message}</FormError> : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={!isDeletionConfirmed(typed, organization.name)}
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
