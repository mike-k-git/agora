"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, ApiClientError } from "@/lib/api/client";
import { fill } from "@/lib/i18n";
import { browserT } from "@/lib/i18n/browser";
import { useT } from "@/lib/i18n/provider";
import { routes } from "@/lib/routes";

/** How long before the pass ends the voter is asked whether they are still there. */
const WARNING_MS = 60_000;

type Pass =
  | { status: "opening" }
  | { status: "open"; expiresAt: number }
  | { status: "failed"; message: string };

/** Asks the BFF for a pass. Never throws: a failure is a state the panel shows. */
async function requestPass(motionId: string): Promise<Pass> {
  try {
    // Counted from the answer on this clock: a little before the server's end, never after.
    const { expiresIn } = await api.openBallotPass(motionId);
    return { status: "open", expiresAt: Date.now() + expiresIn * 1000 };
  } catch (error) {
    return {
      status: "failed",
      message:
        error instanceof ApiClientError ? error.message : browserT().errors.unreadableResponse,
    };
  }
}

/**
 * The ballot pass of one motion (`src/lib/api/ballot-pass.ts`), seen from the panel.
 *
 * Asked for once when the panel can vote, renewed only by the voter. A minute before it
 * ends, `warning` turns on; when it ends, the page goes to the Dashboard. The session
 * stays: the Dashboard's own requests refresh it as usual. The server refuses a vote
 * without a live pass anyway, so a timer that a background tab delays changes nothing.
 */
export function useBallotPass(motionId: string, closesAt: string, enabled: boolean) {
  const router = useRouter();
  const [pass, setPass] = useState<Pass>({ status: "opening" });
  const [warning, setWarning] = useState(false);
  const [renewing, setRenewing] = useState(false);

  useEffect(() => {
    // A closed motion needs no pass: its buttons are off, and Core would refuse anyway.
    if (!enabled || Date.now() >= Date.parse(closesAt)) return;
    let mounted = true;
    void requestPass(motionId).then((next) => {
      if (mounted) setPass(next);
    });
    return () => {
      mounted = false;
    };
  }, [enabled, closesAt, motionId]);

  useEffect(() => {
    if (pass.status !== "open") return;
    const left = pass.expiresAt - Date.now();
    const warn = setTimeout(() => setWarning(true), Math.max(0, left - WARNING_MS));
    const leave = setTimeout(() => router.replace(routes.dashboard), Math.max(0, left));
    return () => {
      clearTimeout(warn);
      clearTimeout(leave);
    };
  }, [pass, router]);

  /** "Continue voting", and "Try again" after a failed opening. */
  const renew = useCallback(async () => {
    setRenewing(true);
    setPass(await requestPass(motionId));
    setWarning(false);
    setRenewing(false);
  }, [motionId]);

  /** The server said the pass is gone: the same way out as the timer. */
  const expired = useCallback(() => router.replace(routes.dashboard), [router]);

  return {
    pass,
    ready: pass.status === "open",
    warning,
    dismissWarning: () => setWarning(false),
    renewing,
    renew,
    expired,
  };
}

/**
 * Counts down the last minute, and offers the only way to stay. Mounted only while
 * the warning is on, so the count starts from the real time left.
 */
export function BallotPassWarning({
  expiresAt,
  renewing,
  onContinue,
  onDismiss,
}: {
  expiresAt: number;
  renewing: boolean;
  onContinue: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onDismiss())}>
      <DialogContent showCloseButton={false} role="alertdialog">
        <DialogHeader>
          <DialogTitle>{t.ballots.passTitle}</DialogTitle>
          <DialogDescription>{fill(t.ballots.passWarning, { seconds })}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button loading={renewing} onClick={onContinue}>
            {t.ballots.passContinue}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
