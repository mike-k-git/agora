"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Ban, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, queryKeys } from "@/lib/api/client";
import type { MotionDetail } from "@/lib/api/types";
import { isPast } from "@/lib/format";
import { t } from "@/lib/i18n";

const MIN_REASON_LENGTH = 10;

export function MotionAdminActions({ motion }: { motion: MotionDetail }) {
  const queryClient = useQueryClient();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");

  function onMutated(updated: MotionDetail) {
    queryClient.setQueryData(queryKeys.motion(motion.id), updated);
    queryClient.invalidateQueries({ queryKey: ["motions"] });
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
  }

  const cancelMotion = useMutation({
    mutationFn: () => api.cancelMotion(motion.id, reason),
    onSuccess: (updated) => {
      onMutated(updated);
      setCancelOpen(false);
      setReason("");
    },
  });

  const seal = useMutation({
    mutationFn: () => api.sealMotion(motion.id),
    onSuccess: onMutated,
  });

  const votingIsOver = isPast(motion.closesAt);
  const canCancel = motion.status === "PUBLISHED" || motion.status === "OPEN";
  // A failed seal is always retryable; an open motion only once its window has
  // run out, because sealing early would silence units that may still vote.
  const canSeal =
    motion.status === "SEAL_FAILED" || (motion.status === "OPEN" && votingIsOver);
  if (!canCancel && !canSeal) return null;

  return (
    <div className="rounded-xl border border-dashed border-border bg-card/60 p-4">
      <h2 className="font-heading text-sm font-semibold">
        {t.motions.detail.adminActions}
      </h2>

      <div className="mt-3 flex flex-wrap gap-2">
        {canCancel ? (
          <Button variant="destructive" onClick={() => setCancelOpen(true)}>
            <Ban aria-hidden />
            {t.motions.detail.cancelMotion}
          </Button>
        ) : null}

        {canSeal ? (
          <Button variant="outline" disabled={seal.isPending} onClick={() => seal.mutate()}>
            <RefreshCw aria-hidden />
            {motion.status === "SEAL_FAILED"
              ? t.motions.detail.retrySeal
              : t.motions.detail.sealNow}
          </Button>
        ) : null}
      </div>

      {canSeal && motion.status !== "SEAL_FAILED" ? (
        <p className="mt-2 text-xs text-muted-foreground text-pretty">
          {t.motions.detail.sealHint}
        </p>
      ) : null}

      {seal.isError ? (
        <p role="alert" className="mt-3 flex items-center gap-2 text-sm text-destructive">
          <AlertCircle className="size-4 shrink-0" aria-hidden />
          {seal.error.message}
        </p>
      ) : null}

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.motions.detail.cancelTitle}</DialogTitle>
            <DialogDescription>
              {t.motions.detail.cancelDescription}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cancel-reason">{t.motions.detail.cancelReason}</Label>
            <Textarea
              id="cancel-reason"
              rows={4}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t.motions.detail.cancelReasonPlaceholder}
            />
          </div>

          {cancelMotion.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {cancelMotion.error.message}
            </p>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={reason.trim().length < MIN_REASON_LENGTH || cancelMotion.isPending}
              onClick={() => cancelMotion.mutate()}
            >
              {t.motions.detail.cancelConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
