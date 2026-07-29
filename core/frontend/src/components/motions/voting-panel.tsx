"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import { api, queryKeys } from "@/lib/api/client";
import type { MotionDetail, VoteChoice } from "@/lib/api/types";
import { fill, t } from "@/lib/i18n";
import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

const CHOICES: { value: VoteChoice; label: string }[] = [
  { value: "YES", label: t.motions.detail.voteYes },
  { value: "NO", label: t.motions.detail.voteNo },
  { value: "ABSTAIN", label: t.motions.detail.voteAbstain },
];

export function VotingPanel({ motion }: { motion: MotionDetail }) {
  const queryClient = useQueryClient();

  const vote = useMutation({
    mutationFn: (choice: VoteChoice) => api.vote(motion.id, choice),
    onSuccess: (updated) => {
      // The server already returned the new state — write it straight into the
      // cache, then let every list that shows this motion refetch.
      queryClient.setQueryData(queryKeys.motion(motion.id), updated);
      queryClient.invalidateQueries({ queryKey: ["motions"] });
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
  });

  if (motion.status === "PUBLISHED") {
    return (
      <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
        {t.motions.detail.votingNotOpen}{" "}
        {fill(t.motions.opensIn, { duration: formatDuration(motion.opensAt) })}
      </p>
    );
  }

  if (motion.status !== "OPEN") return null;

  if (!motion.isEligible) {
    return (
      <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
        {t.motions.notEligible}
      </p>
    );
  }

  return (
    <div className="rounded-xl border border-primary/30 bg-accent/40 p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-heading text-sm font-semibold">
          {t.motions.detail.votingPanel}
        </h2>
        <span className="text-xs text-muted-foreground">
          {fill(t.motions.closesIn, { duration: formatDuration(motion.closesAt) })}
        </span>
      </div>

      <div role="group" aria-label={t.motions.detail.votingPanel} className="mt-3 flex flex-wrap gap-2">
        {CHOICES.map((choice) => {
          const selected = motion.myVote === choice.value;
          return (
            <Button
              key={choice.value}
              size="lg"
              variant={selected ? "default" : "outline"}
              aria-pressed={selected}
              disabled={vote.isPending}
              onClick={() => vote.mutate(choice.value)}
              className={cn("min-w-24 flex-1 sm:flex-none", selected && "ring-2 ring-ring/40")}
            >
              {selected ? <Check aria-hidden /> : null}
              {choice.label}
            </Button>
          );
        })}
      </div>

      {vote.isError ? (
        <p role="alert" className="mt-3 flex items-center gap-2 text-sm text-destructive">
          <AlertCircle className="size-4 shrink-0" aria-hidden />
          {vote.error.message}
        </p>
      ) : null}

      <p aria-live="polite" className="mt-3 text-xs text-muted-foreground">
        {motion.myVote ? t.motions.detail.voteSaved : t.motions.detail.changeVoteHint}
      </p>
    </div>
  );
}
