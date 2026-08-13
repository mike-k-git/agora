import "server-only";

/**
 * The single switch between the in-memory demo store and the real backend.
 *
 * Off unless asked for, and that direction is the point: an unset variable
 * means every request goes to the network and fails loudly if nothing answers.
 * The reverse default — falling back to the store when configuration is
 * missing — is what lets a deployment serve invented data and look healthy
 * doing it, because a forgotten setting produces working screens instead of an
 * error someone would notice.
 *
 * The comparison is against the exact string because environment variables are
 * always strings: `USE_MOCK_DATA=false` is a *truthy* value in JavaScript, so
 * `Boolean(process.env.USE_MOCK_DATA)` would turn switching mock data off into
 * switching it on.
 */
export function mockDataEnabled(): boolean {
  return process.env.USE_MOCK_DATA === "true";
}
