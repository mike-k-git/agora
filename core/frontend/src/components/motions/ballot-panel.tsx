"use client";

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { BallotPassWarning, useBallotPass } from "@/components/motions/ballot-pass";
import { RelativeTime, useHasPassed } from "@/components/relative-time";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/form-field";
import { useAuth } from "@/context/auth-context";
import {
  ballotUnitsIn,
  holdsUnitIn,
  castConfirmedBallot,
  describeBallotFailure,
  withdrawConfirmedBallot,
  type BallotFailureView,
} from "@/lib/api/ballot-client";
import { invalidateAfterMotionWrite } from "@/lib/api/motion-cache";
import {
  browserStorage,
  forgetBallot,
  parseBallots,
  readBallotsRaw,
  rememberBallot,
  subscribeBallots,
} from "@/lib/ballot-memory";
import { formatDateTime } from "@/lib/format";
import { fill } from "@/lib/i18n";
import type { BallotChoice } from "@/lib/schemas/ballot";
import type { MotionView } from "@/lib/schemas/motion-draft";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

const choiceOptions = (t: Dictionary): { value: BallotChoice; label: string }[] => [
  { value: "yes", label: t.motions.detail.voteYes },
  { value: "no", label: t.motions.detail.voteNo },
];

const choiceLabel = (t: Dictionary): Record<BallotChoice, string> => ({
  yes: t.motions.detail.voteYes,
  no: t.motions.detail.voteNo,
});

type Intent =
  | { operation: "cast"; unitId: string; choice: BallotChoice }
  | { operation: "withdraw"; unitId: string };

type Outcome =
  | { operation: "cast"; choice: BallotChoice; leafHash: string }
  | { operation: "withdraw" };

async function deliver(motionId: string, intent: Intent): Promise<Outcome> {
  if (intent.operation === "withdraw") {
    await withdrawConfirmedBallot(motionId, intent.unitId);
    return { operation: "withdraw" };
  }
  const { leafHash } = await castConfirmedBallot(motionId, intent.unitId, intent.choice);
  return { operation: "cast", choice: intent.choice, leafHash };
}

/**
 * The ballot of an open motion, for the units the viewer holds in its building.
 *
 * What a vote returned lives in this component's state, which is why this is not
 * `useMutation`: its cache keeps the result and what was sent. Core has no way to read
 * a ballot back, so the confirmation is also kept in this browser (`ballot-memory`),
 * and after a reload the panel says how each unit voted from here, and that it knows
 * only this device.
 *
 * The unit has no default, because voting for the wrong flat is the mistake to prevent.
 * A click sends once, and only the voter sends again.
 */
export function BallotPanel({ motion }: { motion: MotionView }) {
  const t = useT();
  const { scope, session } = useAuth();
  const queryClient = useQueryClient();
  const units = ballotUnitsIn(scope, motion.orgId, motion.voteType, t);
  const closed = useHasPassed(motion.closesAt);
  // Ten minutes per opened ballot, renewed only by the voter; then the Dashboard.
  const ballot = useBallotPass(motion.id, motion.closesAt, units.length > 0);
  const locked = closed || !ballot.ready;

  const [unitId, setUnitId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  // Null on the server and during hydration: only the browser knows what it kept.
  const storedBallots = useSyncExternalStore(
    subscribeBallots,
    () => readBallotsRaw(browserStorage(), session.userId, motion.id),
    () => null,
  );
  const remembered = useMemo(() => parseBallots(storedBallots), [storedBallots]);
  const [failure, setFailure] = useState<{ view: BallotFailureView; intent: Intent } | null>(null);
  // The state above reaches the buttons a render later, which is too late for a double click.
  const sending = useRef(false);

  async function send(intent: Intent) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    // Whatever comes back, an older confirmation for this unit is no longer the news.
    setOutcomes(({ [intent.unitId]: _replaced, ...rest }) => rest);

    try {
      const outcome = await deliver(motion.id, intent);
      setOutcomes((current) => ({ ...current, [intent.unitId]: outcome }));
      if (outcome.operation === "cast") {
        rememberBallot(browserStorage(), session.userId, motion.id, intent.unitId, {
          choice: outcome.choice,
          leafHash: outcome.leafHash,
          at: new Date().toISOString(),
        });
      } else {
        forgetBallot(browserStorage(), session.userId, motion.id, intent.unitId);
      }
      invalidateAfterMotionWrite(queryClient);
    } catch (error) {
      const view = describeBallotFailure(error, intent.operation, t);
      // Nothing reached Core. Same way out as when the timer runs out.
      if (view.failure === "passExpired") ballot.expired();
      setFailure({ view, intent });
      if (view.needsReadBack) invalidateAfterMotionWrite(queryClient);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="ballot-title"
      className="rounded-xl border border-primary/30 bg-accent/40 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="ballot-title" className="font-heading text-sm font-semibold">
          {t.ballots.title}
        </h2>
        <span className="text-xs text-muted-foreground">
          {closed ? t.motions.closed : t.motions.closes} <RelativeTime iso={motion.closesAt} />
        </span>
      </div>

      {closed ? (
        <p role="status" className="mt-3 text-sm text-pretty">
          {t.ballots.deadlinePassed}
        </p>
      ) : null}

      {ballot.pass.status === "failed" && !closed ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <FormError>
            {t.ballots.passFailed} {ballot.pass.message}
          </FormError>
          <Button size="sm" variant="outline" loading={ballot.renewing} onClick={() => void ballot.renew()}>
            {t.common.retry}
          </Button>
        </div>
      ) : null}

      {ballot.warning && ballot.pass.status === "open" && !closed ? (
        <BallotPassWarning
          expiresAt={ballot.pass.expiresAt}
          renewing={ballot.renewing}
          onContinue={() => void ballot.renew()}
          onDismiss={ballot.dismissWarning}
        />
      ) : null}

      {units.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground text-pretty">
          {holdsUnitIn(scope, motion.orgId) ? t.ballots.ownersOnly : t.ballots.noUnit}
        </p>
      ) : (
        <>
          <fieldset className="mt-3" disabled={busy || locked}>
            <legend className="text-xs font-medium text-muted-foreground">
              {t.ballots.unitLegend}
            </legend>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-2">
              {units.map((unit) => (
                <label key={unit.unitId} className="flex min-h-6 items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="ballot-unit"
                    value={unit.unitId}
                    checked={unitId === unit.unitId}
                    onChange={() => setUnitId(unit.unitId)}
                    className="size-4 accent-primary"
                  />
                  {fill(t.ballots.unitOption, { unit: unit.label })}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="mt-3 flex flex-wrap gap-2">
            {choiceOptions(t).map((choice) => (
              <Button
                key={choice.value}
                size="lg"
                variant="outline"
                className="min-w-24 flex-1 sm:flex-none"
                disabled={unitId === null || locked}
                loading={busy}
                onClick={() => {
                  if (unitId) void send({ operation: "cast", unitId, choice: choice.value });
                }}
              >
                {choice.label}
              </Button>
            ))}
            <Button
              size="lg"
              variant="ghost"
              disabled={unitId === null || locked}
              loading={busy}
              onClick={() => {
                if (unitId) void send({ operation: "withdraw", unitId });
              }}
            >
              {t.ballots.withdraw}
            </Button>
          </div>

          {unitId === null ? (
            <p className="mt-2 text-xs text-muted-foreground">{t.ballots.chooseUnitFirst}</p>
          ) : null}

          {failure ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <FormError>{failure.view.message}</FormError>
              {failure.view.canResend && !closed ? (
                <Button
                  size="sm"
                  variant="outline"
                  loading={busy}
                  onClick={() => void send(failure.intent)}
                >
                  {t.ballots.resend}
                </Button>
              ) : null}
            </div>
          ) : null}

          <ul aria-live="polite" className="mt-3 flex flex-col gap-2 empty:hidden">
            {units.flatMap((unit) => {
              const outcome = outcomes[unit.unitId];
              if (!outcome) {
                const kept = remembered[unit.unitId.toLowerCase()];
                if (!kept) return [];
                return (
                  <li key={unit.unitId} className="text-sm text-pretty">
                    <span className="font-medium">
                      {fill(t.ballots.rememberedCast, {
                        unit: unit.label,
                        choice: choiceLabel(t)[kept.choice],
                        time: formatDateTime(kept.at, t),
                      })}
                    </span>
                    <span className="mt-0.5 block text-xs break-all text-muted-foreground">
                      {t.ballots.confirmationCode}: <code>{kept.leafHash}</code>
                    </span>
                  </li>
                );
              }
              return (
                <li key={unit.unitId} className="text-sm text-pretty">
                  {outcome.operation === "cast" ? (
                    <>
                      {fill(t.ballots.castConfirmed, {
                        unit: unit.label,
                        choice: choiceLabel(t)[outcome.choice],
                      })}
                      <span className="mt-0.5 block text-xs break-all text-muted-foreground">
                        {t.ballots.confirmationCode}: <code>{outcome.leafHash}</code>
                      </span>
                    </>
                  ) : (
                    fill(t.ballots.withdrawConfirmed, { unit: unit.label })
                  )}
                </li>
              );
            })}
          </ul>

          <p className="mt-3 text-xs text-muted-foreground text-pretty">
            {t.ballots.stateNotShown}
          </p>
        </>
      )}
    </section>
  );
}
