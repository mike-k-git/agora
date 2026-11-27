"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";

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
import { FormError } from "@/components/ui/form-field";
import { useHasPassed } from "@/components/relative-time";
import { api, queryKeys } from "@/lib/api/client";
import {
  invalidateAfterMotionWrite,
  motionPublishFailureMessage,
  motionWriteNeedsReadBack,
} from "@/lib/api/motion-cache";
import { formatDateTime } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import type { MotionView } from "@/lib/schemas/motion-draft";
import { useT } from "@/lib/i18n/provider";

/**
 * Editing and publishing a saved draft. Publishing publishes what was saved, so
 * it lives here, away from the form and its unsaved text.
 */
export function MotionDraftActions({ motion }: { motion: MotionView }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  /** Core refuses to publish once the opening time has passed, so the button goes with it. */
  const startPassed = useHasPassed(motion.opensAt);
  /** The button turns off only after a render, so a double click gets here twice. */
  const publishing = useRef(false);

  const publish = useMutation({
    mutationFn: () => api.publishMotion(motion.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.motion(motion.id), updated);
      invalidateAfterMotionWrite(queryClient);
      setOpen(false);
    },
    onError: (error) => {
      if (motionWriteNeedsReadBack(error)) {
        queryClient.invalidateQueries({ queryKey: queryKeys.motion(motion.id) });
      }
    },
    onSettled: () => {
      publishing.current = false;
    },
  });

  function confirmPublish() {
    if (publishing.current) return;
    publishing.current = true;
    publish.mutate();
  }

  return (
    <Card variant="dashed">
      <h2 className="font-heading text-sm font-semibold">{t.motions.detail.adminActions}</h2>

      {startPassed ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {fill(t.motions.form.startPassed, { time: formatDateTime(motion.opensAt, t) })}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant={startPassed ? "default" : "outline"}
          render={<Link href={routes.motionEdit(motion.id)} />}
        >
          <Pencil aria-hidden />
          {t.motions.form.edit}
        </Button>
        {startPassed ? null : (
          <Button
            onClick={() => {
              publish.reset();
              setOpen(true);
            }}
          >
            {t.motions.form.publish}
          </Button>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.motions.form.publishTitle}</DialogTitle>
            <DialogDescription>{t.motions.form.publishDescription}</DialogDescription>
          </DialogHeader>

          {publish.isError ? <FormError>{motionPublishFailureMessage(publish.error, t, startPassed)}</FormError> : null}
          {startPassed && !publish.isError ? (
            <FormError>
              {fill(t.motions.form.startPassed, { time: formatDateTime(motion.opensAt, t) })}
            </FormError>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button loading={publish.isPending} disabled={startPassed} onClick={confirmPublish}>
              {t.motions.form.publishConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
