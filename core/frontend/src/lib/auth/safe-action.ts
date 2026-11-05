/**
 * Wraps a Server Action so that a call that fails in transit resolves to
 * `refused` instead of throwing.
 *
 * Calling a Server Action from the browser is a POST that nginx may refuse
 * with 429 (its per-IP and login limits), or that may fail on the way there
 * or back. The action's own try/catch can't turn that into a result, so Next
 * throws in the caller instead. An action that throws on the server lands
 * here too; it is refused the same way, which is what the screens already
 * did by hand. Only a 429 is sure not to have run the action: after a lost
 * response or a server error it may have run, so `refused` means "outcome
 * unknown", not "nothing happened".
 *
 * `refused` is a function because its text has to be in the language of the tab
 * at the moment of the failure, and this runs at import.
 */
export function safe<Args extends unknown[], Result>(
  action: (...args: Args) => Promise<Result>,
  refused: () => Result,
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    try {
      return await action(...args);
    } catch {
      return refused();
    }
  };
}
