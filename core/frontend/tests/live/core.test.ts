import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

/**
 * The same statements as `tests/store`, against a running Core.
 *
 * The store round proves the app is coherent. This round proves the app is
 * coherent *about the backend* — that every trigger reaches an endpoint that
 * exists, that the endpoint changes something, and that the change is visible
 * afterwards. A green store round and a red live round is the exact failure
 * these two are separated to catch.
 *
 * Skipped unless `AGORA_LIVE=1`, because it needs the stack up and it writes:
 * it creates units and invitations, and cleans up the tenures it opens.
 *
 *   make dev-detach
 *   AGORA_LIVE=1 npm run test:live
 *
 * `AGORA_LIVE_URL`, `AGORA_LIVE_ADMIN` and `AGORA_LIVE_PASSWORD` override the
 * defaults, which match the bootstrap in `docs/RUNNING.md`.
 */

const BASE = process.env.AGORA_LIVE_URL ?? "http://localhost:81/api/core";
const ADMIN = process.env.AGORA_LIVE_ADMIN ?? "admin@agora.test";
const PASSWORD = process.env.AGORA_LIVE_PASSWORD ?? "demo1234";
const enabled = process.env.AGORA_LIVE === "1";

type Json = Record<string, unknown>;

async function call(
  path: string,
  init: RequestInit & { token?: string } = {},
): Promise<{ status: number; body: unknown }> {
  const { token, ...rest } = init;
  const response = await fetch(`${BASE}${path}`, {
    ...rest,
    headers: {
      ...(rest.body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...rest.headers,
    },
  });

  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function tokenFor(email: string): Promise<string> {
  const { status, body } = await call("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert.equal(status, 200, `${email} signs in`);
  return (body as Json).accessToken as string;
}

/** A fresh account, so a test never depends on who already exists. */
async function newAccount(): Promise<{ email: string; token: string; id: string }> {
  const email = `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@agora.test`;
  const { status, body } = await call("/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert.equal(status, 201, "registration answers the account it created");

  return { email, id: (body as Json).id as string, token: await tokenFor(email) };
}

let admin = "";
let orgId = "";
const createdUnits: string[] = [];

describe("against a running Core", { skip: enabled ? false : "set AGORA_LIVE=1" }, () => {
  before(async () => {
    admin = await tokenFor(ADMIN);

    const { status, body } = await call("/auth/me", { token: admin });
    assert.equal(status, 200);

    const organizations = (body as Json).organizations as Json[];
    assert.ok(organizations.length > 0, `${ADMIN} administers nothing — see docs/RUNNING.md`);

    const administered = organizations.find((o) => o.isAdmin === true);
    assert.ok(administered, `${ADMIN} is not an administrator of any building`);
    orgId = administered.organizationId as string;
  });

  after(async () => {
    // Units cannot be un-created cheaply, so they are named for the run and
    // left behind rather than deleted with a call that may not exist.
    if (createdUnits.length > 0) {
      console.log(`[live] left ${createdUnits.length} test unit(s) in ${orgId}`);
    }
  });

  describe("what the session is built from", () => {
    test("/auth/me answers the account and its complete access", async () => {
      const { status, body } = await call("/auth/me", { token: admin });
      assert.equal(status, 200);

      const me = body as Json;
      assert.equal(typeof me.id, "string");
      assert.equal(typeof me.email, "string");
      assert.ok(Array.isArray(me.organizations));

      for (const org of me.organizations as Json[]) {
        assert.equal(typeof org.organizationId, "string");
        assert.equal(typeof org.isAdmin, "boolean");
        assert.ok(Array.isArray(org.memberships), "units are grouped under the building");
      }
    });

    test("a brand-new account belongs to nothing, which is a valid session", async () => {
      const fresh = await newAccount();
      const { status, body } = await call("/auth/me", { token: fresh.token });

      assert.equal(status, 200);
      assert.deepEqual((body as Json).organizations, []);
    });

    test("a spent refresh credential is rotated, not reusable", async () => {
      const login = await call("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: ADMIN, password: PASSWORD }),
      });
      const first = (login.body as Json).refreshToken as string;

      const refreshed = await call("/auth/refresh", {
        method: "POST",
        body: JSON.stringify({ refreshToken: first }),
      });
      assert.equal(refreshed.status, 200);
      assert.notEqual((refreshed.body as Json).refreshToken, first, "the credential rotates");

      const replay = await call("/auth/refresh", {
        method: "POST",
        body: JSON.stringify({ refreshToken: first }),
      });
      assert.ok(replay.status >= 400, "a second use of the same credential is refused");
    });
  });

  describe("creating a unit", () => {
    test("appears in the building afterwards", async () => {
      const number = `L-${Date.now().toString().slice(-6)}`;
      const created = await call(`/organizations/${orgId}/units`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ number }),
      });

      assert.equal(created.status, 201);
      const unitId = (created.body as Json).id as string;
      createdUnits.push(unitId);

      const { body } = await call(`/organizations/${orgId}`, { token: admin });
      const units = (body as Json).units as Json[];
      assert.ok(units.some((u) => u.id === unitId), "the read shows what the write made");
    });

    test("the body field is `number`, not `unitNumber`", async () => {
      const wrong = await call(`/organizations/${orgId}/units`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ unitNumber: "X-1" }),
      });
      assert.equal(wrong.status, 400, "the frontend must not drift from this name");
    });
  });

  describe("adding a resident", () => {
    test("an account already in the building is seated directly", async () => {
      // The whole path depends on userId reaching the membership list.
      const { body } = await call(`/organizations/${orgId}/memberships`, { token: admin });
      const rows = body as Json[];
      const withId = rows.find(
        (row) => typeof row.userId === "string" && row.accountActive === true,
      );

      assert.ok(
        withId,
        "no membership carries a userId — direct assignment is impossible without it",
      );

      const unit = await call(`/organizations/${orgId}/units`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ number: `L-seat-${Date.now().toString().slice(-6)}` }),
      });
      const unitId = (unit.body as Json).id as string;
      createdUnits.push(unitId);

      const seated = await call(`/organizations/${orgId}/memberships`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ userId: withId.userId, unitId, role: "TENANT" }),
      });
      assert.equal(seated.status, 201, "the person is placed, with nothing to send");

      const membershipId = (seated.body as Json).id as string;
      const ended = await call(`/memberships/${membershipId}`, {
        token: admin,
        method: "PATCH",
        body: JSON.stringify({ validTo: new Date().toISOString() }),
      });
      assert.equal(ended.status, 200, "and the tenure can be ended again");
    });

    test("an unknown address is invited, and the token is returned once", async () => {
      const unit = await call(`/organizations/${orgId}/units`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ number: `L-inv-${Date.now().toString().slice(-6)}` }),
      });
      const unitId = (unit.body as Json).id as string;
      createdUnits.push(unitId);

      const email = `invitee-${Date.now()}@agora.test`;
      const invited = await call(`/organizations/${orgId}/invites`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ email, unitId, role: "OWNER" }),
      });

      assert.equal(invited.status, 201);
      const claimToken = (invited.body as Json).claimToken as string;
      assert.equal(typeof claimToken, "string");
      assert.equal(claimToken.length, 43, "a 43-character base64url credential");

      const second = await call(`/organizations/${orgId}/invites`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ email, unitId, role: "OWNER" }),
      });
      assert.equal(second.status, 409, "one pending invitation per address per building");

      const inviteId = (invited.body as Json).id as string;
      const revoked = await call(`/invites/${inviteId}`, { token: admin, method: "DELETE" });
      assert.equal(revoked.status, 204, "and withdrawing it needs no body");
    });

    test("a DELETE that announces a JSON body is refused", async () => {
      // The bug this app shipped: proxyJson set the header on every request.
      const unit = await call(`/organizations/${orgId}/units`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ number: `L-hdr-${Date.now().toString().slice(-6)}` }),
      });
      const unitId = (unit.body as Json).id as string;
      createdUnits.push(unitId);

      const invited = await call(`/organizations/${orgId}/invites`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ email: `hdr-${Date.now()}@agora.test`, unitId, role: "OWNER" }),
      });
      const inviteId = (invited.body as Json).id as string;

      const withHeader = await fetch(`${BASE}/invites/${inviteId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
      });
      assert.equal(withHeader.status, 400, "an empty body may not claim to be JSON");

      const without = await call(`/invites/${inviteId}`, { token: admin, method: "DELETE" });
      assert.equal(without.status, 204);
    });

    test("a claimed invitation grants the unit", async () => {
      const unit = await call(`/organizations/${orgId}/units`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ number: `L-clm-${Date.now().toString().slice(-6)}` }),
      });
      const unitId = (unit.body as Json).id as string;
      createdUnits.push(unitId);

      const joiner = await newAccount();
      const invited = await call(`/organizations/${orgId}/invites`, {
        token: admin,
        method: "POST",
        body: JSON.stringify({ email: joiner.email, unitId, role: "OWNER" }),
      });

      const claimed = await call("/invites/claim", {
        token: joiner.token,
        method: "POST",
        body: JSON.stringify({ token: (invited.body as Json).claimToken }),
      });
      // 200 and not 201: the schema declares it, because claiming completes an
      // invitation that already existed rather than creating something new.
      assert.equal(claimed.status, 200);

      const { body } = await call("/auth/me", { token: joiner.token });
      const organizations = (body as Json).organizations as Json[];
      assert.equal(organizations.length, 1, "the account now belongs to the building");

      const units = organizations[0].memberships as Json[];
      assert.ok(units.some((m) => m.unitId === unitId), "and holds the unit it accepted");
    });
  });

  describe("what a resident may not read", () => {
    test("the membership list is administrator-only, answered as absence", async () => {
      const outsider = await newAccount();
      const { status } = await call(`/organizations/${orgId}/memberships`, {
        token: outsider.token,
      });

      assert.equal(status, 404, "not 403 — a refusal would confirm the building exists");
    });
  });

  describe("editing the building", () => {
    test("a rename is visible on the next read, and an address can be cleared", async () => {
      const { body: before } = await call(`/organizations/${orgId}`, { token: admin });
      const original = before as Json;

      const renamed = await call(`/organizations/${orgId}`, {
        token: admin,
        method: "PATCH",
        body: JSON.stringify({ name: "Live Test Name" }),
      });
      assert.equal(renamed.status, 200);

      const { body: after } = await call(`/organizations/${orgId}`, { token: admin });
      assert.equal((after as Json).name, "Live Test Name");

      const cleared = await call(`/organizations/${orgId}`, {
        token: admin,
        method: "PATCH",
        body: JSON.stringify({ address: null }),
      });
      assert.equal(cleared.status, 200);
      const { body: emptied } = await call(`/organizations/${orgId}`, { token: admin });
      assert.equal((emptied as Json).address, null, "null clears rather than empties");

      await call(`/organizations/${orgId}`, {
        token: admin,
        method: "PATCH",
        body: JSON.stringify({ name: original.name, address: original.address ?? null }),
      });
    });

    test("an empty change is refused", async () => {
      const { status } = await call(`/organizations/${orgId}`, {
        token: admin,
        method: "PATCH",
        body: JSON.stringify({}),
      });
      assert.ok(status >= 400);
    });
  });

  describe("what does not exist yet", () => {
    test("the governance endpoints answer as a missing route, in one envelope", async () => {
      for (const path of ["/motions", "/proposals", "/bylaws", "/notifications", "/dashboard"]) {
        const { status, body } = await call(path, { token: admin });

        assert.equal(status, 404, `${path} unexpectedly exists — wire it up`);
        assert.equal(
          (body as Json).detail,
          "The requested route does not exist.",
          `${path} must keep the wording isRouteMissing matches on`,
        );
      }
    });
  });
});
