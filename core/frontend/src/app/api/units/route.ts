import { createOrgUnit } from "@/lib/api/core-units";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import { readUnits } from "@/lib/api/reads";
import { upstreamAuth } from "@/lib/api/upstream";
import { membershipFor } from "@/lib/auth/viewer";
import { en } from "@/lib/i18n/en";
import { createUnitSchema } from "@/lib/schemas/resident";
import { createUnit } from "@/lib/mock/store";

/**
 * The resident directory, for one building or for every building the panel
 * covers.
 *
 * Core has no endpoint that answers this question. It cannot: it holds a token
 * and not a session, so it cannot tell which panel the viewer is standing in,
 * and for someone who administers one building and rents in two others there is
 * no answer that is right for both hats. That decision belongs here, where the
 * session is, and the fan-out below is what it looks like — one upstream read
 * per building the viewer actually administers.
 *
 * That is also why this is not `GET /organizations/{id}/units` proxied
 * straight through: the building is still never a request parameter
 * (`docs/BACKEND-CONTRACT.md` §3.2). The browser names no organization; this
 * handler derives the list from the session and the upstream path is an
 * implementation detail of the hop it makes on the viewer's behalf.
 */
export async function GET() {
  return withScope(readUnits);
}

/**
 * Adds a unit to a building.
 *
 * The building is named in the body, which is the exception §3.2 allows for
 * creation: a unit that does not exist yet cannot carry its own building, and
 * the session may be pointed at all of them at once. `membershipFor` turns that
 * name into a membership of the viewer's own before anything is created, so the
 * id is a request rather than a grant.
 */
export async function POST(request: Request) {
  return withScope(async (viewer) => {
    const input = await parseBody(request, createUnitSchema(en));
    if (mockDataEnabled()) return createUnit(viewer, input);

    const membership = membershipFor(viewer, input.orgId, "unit:create");
    return createOrgUnit(membership, input, await upstreamAuth(viewer));
  });
}
