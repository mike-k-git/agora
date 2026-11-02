// The journey, steps 1–3 in one run. It starts from an empty database with only
// the superuser, and every checkpoint uses what the earlier ones created through
// the API, so it proves the steps connect and each record has the right status
// at each point. Each checkpoint names the cases (tests/CASES.md) it exercises.
// A checkpoint whose setup fails or whose route is not built is BLOCKED, not
// FAIL (its assertions never ran); once a checkpoint fails or is blocked, the
// ones after it are BLOCKED. run.sh runs it after
// the checks, or on its own with: sh tests/e2e/run.sh flow
import assert from "node:assert/strict";
import { test } from "node:test";

import { NotBuilt, PASSWORD, SetupError, core, email, given, login, record } from "./lib.mjs";

const ORGANISATION = "E2E Residences";

test("journey, steps 1–3", async () => {
  const flow = {};
  let blockedBy = null;
  const checkpoint = async (ids, name, fn) => {
    const entry = { journey: name, ids };
    if (blockedBy !== null) {
      record({ ...entry, result: "BLOCKED", detail: `after: ${blockedBy}` });
      return;
    }
    try {
      await fn();
      record({ ...entry, result: "PASS", detail: "" });
    } catch (error) {
      blockedBy = name;
      const blocked = error instanceof SetupError || error instanceof NotBuilt;
      record({ ...entry, result: blocked ? "BLOCKED" : "FAIL", detail: String(error.message).split("\n")[0] });
    }
  };

  const signUp = async (label) => {
    const created = await core("POST", "/auth/register", { body: { email: email(label), password: PASSWORD } });
    assert.equal(created.status, 201, created.text);
    const tokens = await login(email(label), PASSWORD);
    return { id: created.body.id, email: email(label), token: tokens.accessToken };
  };

  await checkpoint([], "start: empty database, only the superuser", async () => {
    flow.superuser = given({}).superuser;
  });

  await checkpoint(["1.1", "1.4", "1.6"], "the future admin signs up and logs in", async () => {
    flow.admin = await signUp("admin");
    const me = await core("GET", "/auth/me", { token: flow.admin.token });
    assert.deepEqual(me.body.organizations, [], me.text);
  });

  await checkpoint(["2.1"], "they request the organisation: PENDING", async () => {
    const reply = await core("POST", "/organizations/requests", {
      token: flow.admin.token,
      body: { name: ORGANISATION, address: "1 Test Street" },
    });
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.body.status, "PENDING");
    flow.requestId = reply.body.id;
  });

  await checkpoint(["1.4", "2.9"], "the superuser logs in and sees the request pending", async () => {
    flow.superuser.token = (await login(flow.superuser.email, flow.superuser.password)).accessToken;
    const list = await core("GET", "/organization-requests", { token: flow.superuser.token });
    assert.equal(list.status, 200, list.text);
    const items = Array.isArray(list.body) ? list.body : list.body.items;
    const request = items.find((r) => r.id === flow.requestId);
    assert.ok(request, `the request is not listed: ${list.text}`);
    assert.equal(request.status, "PENDING");
  });

  await checkpoint(["2.3"], "the superuser approves: APPROVED, the requester is admin", async () => {
    const reply = await core("PATCH", `/organization-requests/${flow.requestId}`, {
      token: flow.superuser.token,
      body: { status: "APPROVED" },
    });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.status, "APPROVED");
    const me = await core("GET", "/auth/me", { token: flow.admin.token });
    const org = me.body.organizations.find((o) => o.organizationName === ORGANISATION);
    assert.ok(org, me.text);
    assert.equal(org.isAdmin, true);
    flow.orgId = org.organizationId;
  });

  // Adds one unit; it does not prove 2.5's uniqueness rule, so it cites no case.
  await checkpoint([], "the admin adds unit 1A", async () => {
    const reply = await core("POST", `/organizations/${flow.orgId}/units`, {
      token: flow.admin.token,
      body: { number: "1A" },
    });
    assert.equal(reply.status, 201, reply.text);
    flow.unitId = reply.body.id;
  });

  await checkpoint(["2.6"], "the admin invites an owner and a tenant to 1A: both PENDING", async () => {
    flow.invites = {};
    for (const [label, role] of [["owner", "OWNER"], ["tenant", "TENANT"]]) {
      const reply = await core("POST", `/organizations/${flow.orgId}/invites`, {
        token: flow.admin.token,
        body: { email: email(label), unitId: flow.unitId, role },
      });
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.status, "PENDING");
      flow.invites[label] = reply.body;
    }
  });

  await checkpoint(["1.1", "3.1", "3.2"], "the owner and the tenant sign up and claim their invites", async () => {
    for (const [label, role] of [["owner", "OWNER"], ["tenant", "TENANT"]]) {
      flow[label] = await signUp(label);
      const claim = await core("POST", "/invites/claim", {
        token: flow[label].token,
        body: { token: flow.invites[label].claimToken },
      });
      assert.equal(claim.status, 200, claim.text);
      assert.equal(claim.body.type, role);
      assert.equal(claim.body.unitId, flow.unitId);
    }
  });

  await checkpoint(["3.8"], "both invites are now CLAIMED", async () => {
    const list = await core("GET", `/organizations/${flow.orgId}/invites`, { token: flow.admin.token });
    assert.equal(list.status, 200, list.text);
    const items = Array.isArray(list.body) ? list.body : list.body.items;
    for (const label of ["owner", "tenant"]) {
      const invite = items.find((i) => i.id === flow.invites[label].id);
      assert.ok(invite, `the ${label} invite is not listed: ${list.text}`);
      assert.equal(invite.status, "CLAIMED", `${label} invite`);
    }
  });

  await checkpoint(["3.5"], "the owner's /auth/me shows OWNER of 1A, no admin rights", async () => {
    const me = await core("GET", "/auth/me", { token: flow.owner.token });
    const org = me.body.organizations.find((o) => o.organizationId === flow.orgId);
    assert.ok(org, me.text);
    assert.equal(org.isAdmin, false);
    assert.equal(org.memberships[0].unitRole, "OWNER");
    assert.equal(org.memberships[0].unitId, flow.unitId);
  });

  await checkpoint(["3.6"], "the admin's member list holds exactly the owner and the tenant", async () => {
    const list = await core("GET", `/organizations/${flow.orgId}/memberships`, { token: flow.admin.token });
    assert.equal(list.status, 200, list.text);
    const members = list.body.map((m) => `${m.userEmail} ${m.type} ${m.unitNumber}`).sort();
    assert.deepEqual(members, [`${email("owner")} OWNER 1A`, `${email("tenant")} TENANT 1A`]);
  });

  assert.equal(blockedBy, null, `the flow stops at: ${blockedBy}`);
});
