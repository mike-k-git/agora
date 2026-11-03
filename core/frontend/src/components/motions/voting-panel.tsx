"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError } from "@/components/ui/form-field";
import { api, queryKeys } from "@/lib/api/client";
import type { MotionDetail, UnitBallot, VoteChoice } from "@/lib/api/types";
import { fill, t } from "@/lib/i18n";
import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

const CHOICES: { value: VoteChoice; label: string }[] = [
  { value: "YES", label: t.motions.detail.voteYes },
  { value: "NO", label: t.motions.detail.voteNo },
  { value: "ABSTAIN", label: t.motions.detail.voteAbstain },
];

/**
 * One unit's ballot: three buttons, and the unit's own current choice.
 *
 * Rendered once per unit the viewer holds in this building. Two flats mean two
 * of these, they are independent, and nothing here nudges them towards the same
 * answer — a co-owner is entitled to vote one flat yes and the other no.
 */
function BallotGroup({
  ballot,
  label,
  pending,
  onChoose,
}: {
  ballot: UnitBallot;
  /** Null when there is only one ballot and naming its unit adds nothing. */
  label: string | null;
  pending: boolean;
  onChoose: (choice: VoteChoice) => void;
}) {
  const groupLabel = label ?? t.motions.detail.votingPanel;

  return (
    <div className="mt-3">
      {label ? (
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{label}</p>
      ) : null}

      <div role="group" aria-label={groupLabel} className="flex flex-wrap gap-2">
        {CHOICES.map((choice) => {
          const selected = ballot.choice === choice.value;
          return (
            <Button
              key={choice.value}
              size="lg"
              variant={selected ? "default" : "outline"}
              aria-pressed={selected}
              loading={pending}
              onClick={() => onChoose(choice.value)}
              className={cn(
                "min-w-24 flex-1 sm:flex-none",
                selected && "ring-2 ring-ring/40",
              )}
            >
              {selected ? <Check aria-hidden /> : null}
              {choice.label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

export function VotingPanel({ motion }: { motion: MotionDetail }) {
  const queryClient = useQueryClient();

  const vote = useMutation({
    mutationFn: ({ choice, unitId }: { choice: VoteChoice; unitId: string }) =>
      api.vote(motion.id, choice, unitId),
    onSuccess: (updated) => {
      // The server already returned the new state — write it straight into the
      // cache, then let every list that shows this motion refetch.
      queryClient.setQueryData(queryKeys.motionShowroom(motion.id), updated);
      queryClient.invalidateQueries({ queryKey: ["motions"] });
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
  });

  if (motion.status === "PUBLISHED") {
    return (
      <Card render={<p />} className="text-sm text-muted-foreground">
        {t.motions.detail.votingNotOpen}{" "}
        {fill(t.motions.opensIn, { duration: formatDuration(motion.opensAt) })}
      </Card>
    );
  }

  if (motion.status !== "OPEN") return null;

  if (!motion.isEligible) {
    return (
      <Card render={<p />} className="text-sm text-muted-foreground">
        {t.motions.notEligible}
      </Card>
    );
  }

  const several = motion.myBallots.length > 1;
  const cast = motion.myBallots.filter((ballot) => ballot.choice !== null).length;

  return (
    <div className="rounded-xl border border-primary/30 bg-accent/40 p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-heading text-sm font-semibold">
          {several ? t.motions.detail.votingPanelUnits : t.motions.detail.votingPanel}
        </h2>
        <span className="text-xs text-muted-foreground">
          {fill(t.motions.closesIn, { duration: formatDuration(motion.closesAt) })}
        </span>
      </div>

      {/* Said once, above the groups: without it two sets of identical buttons
          read as a rendering fault rather than as two ballots. */}
      {several ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {fill(t.motions.detail.ballotsHint, { count: motion.myBallots.length })}
        </p>
      ) : null}

      {motion.myBallots.map((ballot) => (
        <BallotGroup
          key={ballot.unitId}
          ballot={ballot}
          label={
            several ? fill(t.motions.detail.ballotForUnit, { unit: ballot.unit }) : null
          }
          // Every group waits together: the mutation returns the whole motion,
          // so a second click while the first is in flight would be answered
          // with state that does not include it.
          pending={vote.isPending}
          onChoose={(choice) => vote.mutate({ choice, unitId: ballot.unitId })}
        />
      ))}

      {vote.isError ? (
        <FormError className="mt-3">{vote.error.message}</FormError>
      ) : null}

      <p aria-live="polite" className="mt-3 text-xs text-muted-foreground">
        {cast > 0 ? t.motions.detail.voteSaved : t.motions.detail.changeVoteHint}
      </p>
    </div>
  );
}
