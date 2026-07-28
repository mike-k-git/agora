/**
 * One character matches almost everything, which makes the ranking meaningless
 * and the result list a wall. The store enforces this by returning nothing;
 * the header keeps its submit button disabled so the rule is visible before
 * the trip rather than after it.
 */
export const MIN_QUERY_LENGTH = 2;
