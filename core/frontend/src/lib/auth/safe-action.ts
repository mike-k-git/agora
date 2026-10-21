/**
 * Wraps a Server Action so that a call which never reached it resolves to
 * `refused` instead of throwing.
 *
 * Calling a Server Action from the browser is a POST that nginx may refuse
 * with 429 (its per-IP and login limits), or that may not get through at all.
 * Either way the action's own try/catch never runs, and Next throws in the
 * caller instead. An action that throws on the server lands here too; it is
 * refused the same way, which is what the screens already did by hand.
 */
export function safe<Args extends unknown[], Result>(
  action: (...args: Args) => Promise<Result>,
  refused: Result,
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    try {
      return await action(...args);
    } catch {
      return refused;
    }
  };
}
