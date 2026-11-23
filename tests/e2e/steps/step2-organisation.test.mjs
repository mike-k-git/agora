// Step 2 — Organisation, units and invites (epic #186). Level B checks of cases
// 2.x in tests/CASES.md; each starts from an empty database plus the records it names.
import assert from "node:assert/strict";

import { check, core, email } from "../lib.mjs";

const ORGANISATION = "E2E Residences";

const requested = {
  users: { requester: { email: email("requester") }, outsider: { email: email("outsider") } },
  requests: { request: { requester: "requester", name: ORGANISATION, address: "1 Test Street" } },
};

const organisation = (units = {}) => ({
  users: { admin: { email: email("admin") }, outsider: { email: email("outsider") } },
  organizations: { org: { name: ORGANISATION, admins: ["admin"], units } },
});

check(
  "2.1",
  { users: { requester: { email: email("requester") } } },
  async ({ users }) => {
    const reply = await core("POST", "/organizations/requests", {
      token: users.requester.token,
      body: { name: ORGANISATION, address: "1 Test Street" },
    });
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.body.status, "PENDING");
    assert.equal(reply.body.requesterUserId, users.requester.id);
  },
);

check("2.2", requested, async ({ users, requests }) => {
  const reply = await core("PATCH", `/organization-requests/${requests.request.id}`, {
    token: users.outsider.token,
    body: { status: "APPROVED" },
  });
  assert.equal(reply.status, 403, reply.text);
});

check(
  "2.3",
  requested,
  async ({ superuser, users, requests }) => {
    const reply = await core("PATCH", `/organization-requests/${requests.request.id}`, {
      token: superuser.token,
      body: { status: "APPROVED" },
    });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.status, "APPROVED");
    assert.equal(reply.body.reviewedByUserId, superuser.id);
    const me = await core("GET", "/auth/me", { token: users.requester.token });
    assert.equal(me.status, 200, me.text);
    const org = me.body.organizations.find((o) => o.organizationName === ORGANISATION);
    assert.ok(org, `the requester's /auth/me lists no such organisation: ${me.text}`);
    assert.equal(org.isAdmin, true);
  },
);

check(
  "2.4",
  requested,
  async ({ superuser, users, requests }) => {
    const reply = await core("PATCH", `/organization-requests/${requests.request.id}`, {
      token: superuser.token,
      body: { status: "REJECTED", rejectionReason: "Not a residential building" },
    });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.status, "REJECTED");
    const me = await core("GET", "/auth/me", { token: users.requester.token });
    assert.deepEqual(me.body.organizations, [], me.text);
  },
);

check("2.5", organisation(), async ({ users, organizations }) => {
  const path = `/organizations/${organizations.org.id}/units`;
  const a = await core("POST", path, { token: users.admin.token, body: { number: "1A", name: "First floor A" } });
  assert.equal(a.status, 201, `unit 1A: ${a.text}`);
  const b = await core("POST", path, { token: users.admin.token, body: { number: "1B" } });
  assert.equal(b.status, 201, `unit 1B: ${b.text}`);
  const duplicate = await core("POST", path, { token: users.admin.token, body: { number: "1A" } });
  assert.equal(duplicate.status, 409, `second unit 1A: ${duplicate.text}`);
});

check(
  "2.6",
  organisation({ "1A": {} }),
  async ({ users, organizations }) => {
    const path = `/organizations/${organizations.org.id}/invites`;
    const unitId = organizations.org.units["1A"];
    const owner = await core("POST", path, {
      token: users.admin.token,
      body: { email: email("owner"), unitId, role: "OWNER" },
    });
    assert.equal(owner.status, 201, owner.text);
    assert.equal(owner.body.status, "PENDING");
    assert.equal(owner.body.claimToken.length, 43);
    const tenant = await core("POST", path, {
      token: users.admin.token,
      body: { email: email("tenant"), unitId, role: "TENANT" },
    });
    assert.equal(tenant.status, 201, tenant.text);
    assert.equal(tenant.body.role, "TENANT");
  },
);

check(
  "2.7",
  () => ({
    ...organisation({ "1B": {} }),
    users: { admin: { email: email("admin") }, invitee: { email: email("invitee") } },
    invites: { invite: { organization: "org", unit: "1B", email: email("invitee"), role: "OWNER" } },
  }),
  async ({ users, invites }) => {
    const revoke = await core("DELETE", `/invites/${invites.invite.id}`, { token: users.admin.token });
    assert.equal(revoke.status, 204, revoke.text);
    const claim = await core("POST", "/invites/claim", {
      token: users.invitee.token,
      body: { token: invites.invite.claimToken },
    });
    assert.ok(claim.status >= 400 && claim.status < 500, `claim of a revoked invite answered ${claim.status}: ${claim.text}`);
  },
);

check(
  "2.8",
  organisation(),
  async ({ users, organizations }) => {
    const read = await core("GET", `/organizations/${organizations.org.id}`, { token: users.outsider.token });
    assert.equal(read.status, 404, read.text);
    const write = await core("POST", `/organizations/${organizations.org.id}/units`, {
      token: users.outsider.token,
      body: { number: "9Z" },
    });
    assert.equal(write.status, 404, write.text);
  },
);

check(
  "2.9",
  () => ({
    users: { requester: { email: email("requester") }, other: { email: email("other") } },
    requests: {
      pending: { requester: "requester", name: ORGANISATION },
      second: { requester: "other", name: "E2E Gardens" },
    },
  }),
  async ({ superuser, requests }) => {
    const list = await core("GET", "/organization-requests", { token: superuser.token });
    assert.equal(list.status, 200, list.text);
    const items = Array.isArray(list.body) ? list.body : list.body.items;
    assert.ok(Array.isArray(items), `no list of requests: ${list.text}`);
    for (const key of ["pending", "second"]) {
      const request = items.find((r) => r.id === requests[key].id);
      assert.ok(request, `request ${key} is not listed: ${list.text}`);
      assert.equal(request.status, "PENDING");
    }
  },
);

check(
  "2.10",
  () => ({
    ...organisation({ "1A": {} }),
    invites: { invite: { organization: "org", unit: "1A", email: email("invitee"), role: "OWNER" } },
  }),
  async ({ users, organizations }) => {
    const path = `/organizations/${organizations.org.id}`;
    const refused = await core("DELETE", path, { token: users.outsider.token });
    assert.equal(refused.status, 404, `outsider: ${refused.text}`);
    const still = await core("GET", path, { token: users.admin.token });
    assert.equal(still.status, 200, `after the outsider's attempt: ${still.text}`);
    const deleted = await core("DELETE", path, { token: users.admin.token });
    assert.equal(deleted.status, 204, deleted.text);
    const gone = await core("GET", path, { token: users.admin.token });
    assert.equal(gone.status, 404, `after the delete: ${gone.text}`);
    const me = await core("GET", "/auth/me", { token: users.admin.token });
    assert.equal(me.status, 200, me.text);
    assert.equal(
      me.body.organizations.find((o) => o.organizationName === ORGANISATION),
      undefined,
      `the admin's /auth/me still lists the organisation: ${me.text}`,
    );
    const again = await core("DELETE", path, { token: users.admin.token });
    assert.equal(again.status, 404, `second delete: ${again.text}`);
  },
);

check(
  "2.11",
  () => ({
    ...organisation({ "1A": {} }),
    users: { admin: { email: email("admin") }, tenant: { email: email("tenant") } },
    memberships: [{ user: "tenant", organization: "org", unit: "1A", type: "TENANT" }],
  }),
  async ({ users, organizations }) => {
    const path = `/organizations/${organizations.org.id}`;
    const refused = await core("DELETE", path, { token: users.admin.token });
    assert.equal(refused.status, 409, refused.text);
    const read = await core("GET", path, { token: users.admin.token });
    assert.equal(read.status, 200, `after the refusal: ${read.text}`);
    assert.equal(read.body.units.length, 1, `the unit is gone: ${read.text}`);
  },
);
