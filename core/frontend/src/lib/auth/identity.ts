import {
  ALL_BUILDINGS,
  canUsePanel,
  panelMemberships,
  type OrgMembership,
  type Panel,
} from "@/lib/api/types";

/**
 * Which panel a session stands in, and which building it looks at.
 *
 * This is the one place the rule lives. Both providers call it — the Core
 * provider on login and on every switch, the demo store from `buildIdentity` —
 * because a session assembled by two slightly different rules is a session
 * whose behaviour depends on which backend is running, which is the one thing
 * the two implementations must never disagree about.
 *
 * It imports types and nothing else: no store, no HTTP, no session. A pure
 * function is what makes it callable from both sides without one of them
 * dragging in the other's world.
 */

/**
 * Resolves a requested panel and building against what the account can actually
 * do.
 *
 * Both inputs are **preferences, not instructions**. A panel the account cannot
 * use falls back to one it can; a building outside the resulting panel falls
 * back to that panel's first membership. That matters because the two arrive
 * from a cookie or a click and may be stale — a demotion between two clicks
 * must produce a usable session rather than one that validation rejects
 * outright.
 *
 * The ordering of the fallbacks is a product decision, not an accident:
 * residency is the default hat. Most people never open the admin panel, and an
 * administrator who also owns a unit should land in their own home rather than
 * in the console.
 *
 * An empty list returns `{ panel: "resident", activeOrgId: null }`. For a Core
 * session that is not an error but the ordinary state of a new account, and
 * `src/proxy.ts` routes it to the welcome page. The demo store treats the same
 * input as a broken fixture and throws — that judgement belongs to the caller,
 * which is why it is not made here.
 */
export function selectScope(
  memberships: OrgMembership[],
  preferred: { panel?: Panel; activeOrgId?: string } = {},
): { panel: Panel; activeOrgId: string | null } {
  if (memberships.length === 0) {
    return { panel: "resident", activeOrgId: null };
  }

  const panel: Panel =
    preferred.panel && canUsePanel(memberships, preferred.panel)
      ? preferred.panel
      : canUsePanel(memberships, "resident")
        ? "resident"
        : canUsePanel(memberships, "admin")
          ? "admin"
          : "resident";

  const scope = panelMemberships(memberships, panel);

  // Unreachable through Core, which lists a building only when the account
  // administers it or holds a unit in it — so every building qualifies for at
  // least one panel. Handled anyway, because the alternative is an identity
  // naming a building its own panel cannot see, and `activeMembership` throws
  // on that rather than rendering the wrong building's data.
  if (scope.length === 0) {
    return { panel, activeOrgId: null };
  }

  const activeOrgId =
    preferred.activeOrgId === ALL_BUILDINGS ||
    scope.some((m) => m.orgId === preferred.activeOrgId)
      ? (preferred.activeOrgId as string)
      : scope[0].orgId;

  return { panel, activeOrgId };
}
