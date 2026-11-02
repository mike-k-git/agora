import type { Verdict } from "@/lib/receipt/verify";

export const STEPS = ["file", "ballot", "result", "chain"] as const;
export type Step = (typeof STEPS)[number];
export type StepState = "pass" | "fail" | "not_run";

function zip(...s: StepState[]): { step: Step; state: StepState }[] {
  return STEPS.map((step, i) => ({ step, state: s[i] }));
}

export function stepsOf(v: Verdict): { step: Step; state: StepState }[] {
  switch (v.kind) {
    case "counted":
      return zip("pass", "pass", "pass", "pass");
    case "not_counted": {
      const i = STEPS.indexOf(v.failed);
      return zip(
        ...STEPS.map((_, j) => {
          if (j < i) return "pass";
          if (j === i) return "fail";
          return "not_run";
        }),
      );
    }
    case "unreachable":
    case "unknown_deployment":
      return zip("pass", "pass", "not_run", "not_run");
    case "unsupported_version":
      return zip("not_run", "not_run", "not_run", "not_run");
  }
}
