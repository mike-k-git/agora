// Step 3 — Invitee joins a unit (epic #187). Level B checks of cases 3.x in
// tests/CASES.md; each starts from an empty database plus the records it names.
import assert from "node:assert/strict";

import { check, core, email } from "../lib.mjs";


// An organisation with unit 1A, its admin, and one invite per role.
const invited = (extraUsers = {}) => ({
  users: {
    admin: { email: email("admin") },
    owner: { email: email("owner") },
    tenant: { email: email("tenant") },
    ...extraUsers,
  },
  organizations: { org: { name: "E2E Residences", admins: ["admin"], units: { "1A": {} } } },
  invites: {
    owner: { organization: "org", unit: "1A", email: email("owner"), role: "OWNER" },
    tenant: { organization: "org", unit: "1A", email: email("tenant"), role: "TENANT" },
  },
});

// The same organisation after both invites were claimed.
const members = {
  users: { admin: { email: email("admin") }, owner: { email: email("owner") }, tenant: { email: email("tenant") } },
  organizations: { org: { name: "E2E Residences", admins: ["admin"], units: { "1A": {} } } },
  memberships: [
    { user: "owner", organization: "org", unit: "1A", type: "OWNER" },
    { user: "tenant", organization: "org", unit: "1A", type: "TENANT" },
  ],
};

check("3.1", invited(), async ({ users, organizations, invites }) => {
  const claim = await core("POST", "/invites/claim", { token: users.owner.token, body: { token: invites.owner.claimToken } });
  assert.equal(claim.status, 200, claim.text);
  assert.equal(claim.body.type, "OWNER");
  assert.equal(claim.body.unitId, organizations.org.units["1A"]);
});

check("3.2", invited(), async ({ users, organizations, invites }) => {
  const claim = await core("POST", "/invites/claim", { token: users.tenant.token, body: { token: invites.tenant.claimToken } });
  assert.equal(claim.status, 200, claim.text);
  assert.equal(claim.body.type, "TENANT");
  assert.equal(claim.body.unitId, organizations.org.units["1A"]);
});

check(
  "3.3",
  invited(),
  async ({ users, invites }) => {
    const first = await core("POST", "/invites/claim", { token: users.owner.token, body: { token: invites.owner.claimToken } });
    assert.equal(first.status, 200, first.text);
    const again = await core("POST", "/invites/claim", { token: users.owner.token, body: { token: invites.owner.claimToken } });
    assert.ok(again.status >= 400 && again.status < 500, `a second claim answered ${again.status}: ${again.text}`);
  },
);

check(
  "3.4",
  invited({ stranger: { email: email("stranger") } }),
  async ({ users, organizations, invites }) => {
    const claim = await core("POST", "/invites/claim", { token: users.stranger.token, body: { token: invites.owner.claimToken } });
    assert.equal(claim.status, 409, `a claim by another email answered ${claim.status}: ${claim.text}`);
    // The refusal leaves the invite for the person it was sent to.
    const list = await core("GET", `/organizations/${organizations.org.id}/invites`, { token: users.admin.token });
    assert.equal(list.status, 200, list.text);
    const items = Array.isArray(list.body) ? list.body : list.body.items;
    const owner = items.find((i) => i.id === invites.owner.id);
    assert.equal(owner?.status, "PENDING", `owner invite after the refused claim: ${list.text}`);
    const own = await core("POST", "/invites/claim", { token: users.owner.token, body: { token: invites.owner.claimToken } });
    assert.equal(own.status, 200, own.text);
    assert.equal(own.body.type, "OWNER");
    assert.equal(own.body.unitId, organizations.org.units["1A"]);
  },
);

check("3.5", members, async ({ users, organizations }) => {
  const me = await core("GET", "/auth/me", { token: users.owner.token });
  assert.equal(me.status, 200, me.text);
  const org = me.body.organizations.find((o) => o.organizationId === organizations.org.id);
  assert.ok(org, me.text);
  assert.equal(org.isAdmin, false);
  assert.equal(org.memberships.length, 1, me.text);
  assert.equal(org.memberships[0].unitRole, "OWNER");
  assert.equal(org.memberships[0].unitId, organizations.org.units["1A"]);
});

check("3.6", members, async ({ users, organizations }) => {
  const list = await core("GET", `/organizations/${organizations.org.id}/memberships`, { token: users.admin.token });
  assert.equal(list.status, 200, list.text);
  const emails = list.body.map((m) => m.userEmail).sort();
  assert.deepEqual(emails, [users.owner.email, users.tenant.email].sort());
});

check(
  "3.7",
  members,
  async ({ users, organizations }) => {
    const list = await core("GET", `/organizations/${organizations.org.id}/memberships`, { token: users.owner.token });
    assert.equal(list.status, 404, list.text);
    const unit = await core("POST", `/organizations/${organizations.org.id}/units`, {
      token: users.owner.token,
      body: { number: "2A" },
    });
    assert.equal(unit.status, 404, unit.text);
  },
);

check("3.8", invited(), async ({ users, organizations, invites }) => {
  const claim = await core("POST", "/invites/claim", { token: users.owner.token, body: { token: invites.owner.claimToken } });
  assert.equal(claim.status, 200, claim.text);
  const list = await core("GET", `/organizations/${organizations.org.id}/invites`, { token: users.admin.token });
  assert.equal(list.status, 200, list.text);
  const items = Array.isArray(list.body) ? list.body : list.body.items;
  const status = Object.fromEntries(items.map((i) => [i.id, i.status]));
  assert.equal(status[invites.owner.id], "CLAIMED", `owner invite: ${list.text}`);
  assert.equal(status[invites.tenant.id], "PENDING", `tenant invite: ${list.text}`);
});

// The admin writes the address in capitals. The fixtures lowercase an invite's
// address themselves, so the invite is created through Core's API, which is the
// rule's path.
check(
  "3.11",
  {
    users: { admin: { email: email("admin") }, resident: { email: email("resident") } },
    organizations: { org: { name: "E2E Residences", admins: ["admin"], units: { "1A": {} } } },
  },
  async ({ users, organizations }) => {
    const invite = await core("POST", `/organizations/${organizations.org.id}/invites`, {
      token: users.admin.token,
      body: { email: users.resident.email.toUpperCase(), unitId: organizations.org.units["1A"], role: "OWNER" },
    });
    assert.equal(invite.status, 201, invite.text);
    const claim = await core("POST", "/invites/claim", { token: users.resident.token, body: { token: invite.body.claimToken } });
    assert.equal(claim.status, 200, claim.text);
    assert.equal(claim.body.type, "OWNER");
    assert.equal(claim.body.unitId, organizations.org.units["1A"]);
  },
);
