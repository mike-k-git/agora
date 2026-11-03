import { test } from "node:test";
import assert from "node:assert/strict";

import { api, ApiClientError, queryKeys } from "@/lib/api/client";

test("API client exposes stable query keys", () => {
  assert.deepEqual(queryKeys.motions("org", "active"), ["motions", "org", "active"]);
  assert.deepEqual(queryKeys.bylaws(true), ["bylaws", { includeRepealed: true }]);
  assert.deepEqual(queryKeys.unit("unit/1"), ["units", "detail", "unit/1"]);
});

test("API client sends every endpoint through same-origin fetch", async () => {
  const previousFetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push(new Request(new URL(String(input), "http://test"), init));
    return new Response("{}", { status: 200 });
  };

  try {
    await Promise.all([
      api.getSession(),
      api.getDashboard(),
      api.getEstate(),
      api.updateBuilding({ orgId: "org" }),
      api.deleteOrganization("org"),
      api.getMotionPage({ organizationId: "org", scope: "active", cursor: "a/b" }),
      api.getMotionShowroom("motion"),
      api.getMotion("motion"),
      api.createMotionDraft({} as never),
      api.saveMotionDraft("motion", { title: "New" }),
      api.publishMotion("motion"),
      api.vote("motion", "YES", "unit"),
      api.cancelMotion("motion", "reason"),
      api.sealMotion("motion"),
      api.getClauses(false),
      api.getClause("clause"),
      api.getClauseOptions("org"),
      api.getProposals("open"),
      api.getProposal("proposal"),
      api.createProposal({} as never),
      api.react("proposal", null),
      api.archiveProposal("proposal", "reason"),
      api.getUnits(),
      api.createUnit({} as never),
      api.getUnit("unit"),
      api.deleteUnit("unit"),
      api.addResident("unit", "owner", "resident@example.test"),
      api.revokeInvite("unit", "invite"),
      api.endMembership("unit", "membership"),
      api.getNotifications(),
      api.markNotificationsRead(null),
      api.search("two words"),
      api.getSettings(),
      api.updateProfile("Name"),
      api.ask("Question"),
    ]);
  } finally {
    globalThis.fetch = previousFetch;
  }

  assert.equal(requests.length, 35);
  assert.equal(requests[0].credentials, "include");
  assert.equal(
    requests.find((request) => request.url.includes("/api/search"))?.url,
    "http://test/api/search?q=two%20words",
  );
});

test("API client reports network and structured HTTP failures", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ detail: [{ loc: ["body", "email"], msg: "invalid" }] }), {
      status: 422,
      headers: { "content-type": "application/json" },
    });

  try {
    await assert.rejects(api.getSession(), (error: unknown) =>
      error instanceof ApiClientError &&
      error.status === 422 &&
      error.message === "email: invalid",
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});
