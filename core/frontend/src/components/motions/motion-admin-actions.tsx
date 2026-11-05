"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ban, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card } from "@/components/ui/card";
import { FormError, FormTextarea } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import type { MotionDetail } from "@/lib/api/types";
import { isPast } from "@/lib/format";
import { useT } from "@/lib/i18n/provider";

const MIN_REASON_LENGTH = 10;

export function MotionAdminActions({ motion }: { motion: MotionDetail }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");

  function onMutated(updated: MotionDetail) {
    queryClient.setQueryData(queryKeys.motionShowroom(motion.id), updated);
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
    <Card variant="dashed">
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
          <Button variant="outline" loading={seal.isPending} onClick={() => seal.mutate()}>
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
        <FormError className="mt-3">{seal.error.message}</FormError>
      ) : null}

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.motions.detail.cancelTitle}</DialogTitle>
            <DialogDescription>
              {t.motions.detail.cancelDescription}
            </DialogDescription>
          </DialogHeader>

          <FormTextarea
            label={t.motions.detail.cancelReason}
            rows={4}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t.motions.detail.cancelReasonPlaceholder}
          />

          {cancelMotion.isError ? (
            <FormError>{cancelMotion.error.message}</FormError>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={reason.trim().length < MIN_REASON_LENGTH}
              loading={cancelMotion.isPending}
              onClick={() => cancelMotion.mutate()}
            >
              {t.motions.detail.cancelConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
