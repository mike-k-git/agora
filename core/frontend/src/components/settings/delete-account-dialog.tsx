"use client";

import { useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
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
import { FormError, FormInput } from "@/components/ui/form-field";
import { eraseAccount } from "@/lib/auth/client-actions";
import { browserStorage, eraseThenForgetBallots } from "@/lib/ballot-memory";
import { routes } from "@/lib/routes";
import {
  accountErasureFormSchema,
  type AccountErasureFormValues,
} from "@/lib/schemas/account-erasure";
import { useT } from "@/lib/i18n/provider";
import { useLocalizedForm } from "@/lib/i18n/use-localized-form";

/**
 * Deletes the account after asking for the current password, as RFC D11 says.
 *
 * It says nothing about an email, because no notice is sent yet (#279), and a
 * mail that fails must never read as a failed erasure.
 *
 * A full navigation on success, not a router push: the session is gone, and it
 * takes every cached answer about this account with it.
 */
export function DeleteAccountDialog() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  /** The button turns off only after a render, so a double click gets here twice. */
  const erasing = useRef(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useLocalizedForm<AccountErasureFormValues>({
    resolver: zodResolver(accountErasureFormSchema(t)),
    defaultValues: { password: "" },
  });

  async function onSubmit(values: AccountErasureFormValues) {
    if (erasing.current) return;
    erasing.current = true;
    setFormError(null);

    try {
      const result = await eraseThenForgetBallots(() => eraseAccount(values), browserStorage());
      if (result.ok) {
        window.location.assign(`${routes.login}?accountDeleted=1`);
        return;
      }
      setFormError(result.message);
      reset();
    } finally {
      erasing.current = false;
    }
  }

  return (
    <>
      <Button variant="destructive" size="sm" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden />
        {t.settings.deleteConfirm}
      </Button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            reset();
            setFormError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.settings.deleteTitle}</DialogTitle>
            <DialogDescription>{t.settings.deleteWarning}</DialogDescription>
          </DialogHeader>

          <form
            id="delete-account"
            method="post"
            noValidate
            onSubmit={(event) => void handleSubmit(onSubmit)(event)}
            className="flex flex-col gap-4"
          >
            <FormInput
              label={t.settings.deletePassword}
              type="password"
              autoComplete="current-password"
              error={errors.password?.message}
              {...register("password")}
            />
            {formError ? <FormError>{formError}</FormError> : null}
          </form>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              type="submit"
              form="delete-account"
              variant="destructive"
              loading={isSubmitting}
            >
              {isSubmitting ? t.settings.deleteWorking : t.settings.deleteConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
