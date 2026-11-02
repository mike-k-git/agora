import { test } from "node:test";
import assert from "node:assert/strict";

import type { OrgMembership } from "@/lib/api/types";
import {
  deleteOrgUnit,
  endUnitMembership,
  fetchOrgUnits,
  requestOrganizationDeletion,
  revokeUnitInvite,
} from "@/lib/api/core-residents";
import { ApiError } from "@/lib/mock/store";

const viewerMemberships: OrgMembership[] = [
  {
    orgId: "org-a",
    orgName: "Building A",
    orgAddress: null,
    isAdmin: true,
    units: [],
  },
];

const now = new Date();
const yesterday = new Date(now.getTime() - 86_400_000).toISOString();
const tomorrow = new Date(now.getTime() + 86_400_000).toISOString();

function membership(
  id: string,
  unitId: string,
  options: Partial<{
    type: "OWNER" | "TENANT";
    accountActive: boolean;
    userId: string | null;
    userEmail: string | null;
    validFrom: string | null;
    validTo: string | null;
  }> = {},
) {
  return {
    id,
    unitId,
    type: options.type ?? "OWNER",
    accountActive: options.accountActive ?? true,
    userId: options.userId === undefined ? `user-${id}` : options.userId,
    userEmail:
      options.userEmail === undefined ? `${id}@example.test` : options.userEmail,
    validFrom: options.validFrom ?? null,
    validTo: options.validTo ?? null,
  };
}

async function withCore(
  responses: Record<string, unknown>,
  run: (requests: string[]) => Promise<void>,
) {
  const previousUrl = process.env.AGORA_API_URL;
  const previousFetch = globalThis.fetch;
  process.env.AGORA_API_URL = "http://core.test/";
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push(`${init?.method ?? "GET"} ${url}`);
    const path = new URL(url).pathname;
    if (!(path in responses)) throw new Error(`Unexpected Core request: ${path}`);
    return new Response(JSON.stringify(responses[path]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await run(requests);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previousUrl;
  }
}

test("unit status follows current owner account and tenure state", async () => {
  const units = [
    { id: "empty", number: "1A", name: null },
    { id: "tenant", number: "1B", name: null },
    { id: "active", number: "1C", name: null },
    { id: "erased", number: "1D", name: null },
    { id: "missing-user", number: "1E", name: null },
    { id: "future", number: "1F", name: null },
    { id: "ended", number: "1G", name: null },
    { id: "mixed", number: "1H", name: null },
    { id: "no-email", number: "1I", name: null },
  ];
  const rows = [
    membership("tenant-row", "tenant", { type: "TENANT" }),
    membership("active-row", "active"),
    membership("erased-row", "erased", { accountActive: false }),
    membership("missing-row", "missing-user", {
      accountActive: false,
      userId: null,
      userEmail: null,
    }),
    membership("future-row", "future", { validFrom: tomorrow }),
    membership("ended-row", "ended", { validTo: yesterday }),
    membership("mixed-ended", "mixed", { accountActive: true, validTo: yesterday }),
    membership("mixed-active", "mixed"),
    membership("no-email-row", "no-email", { userEmail: null }),
  ];

  await withCore(
    {
      "/organizations/org-a": {
        id: "org-a",
        name: "Core name",
        address: null,
        units,
      },
      "/organizations/org-a/memberships": rows,
    },
    async () => {
      const result = await fetchOrgUnits(viewerMemberships[0], {});
      assert.deepEqual(
        Object.fromEntries(result.map((unit) => [unit.id, unit.status])),
        {
          empty: "inactive",
          tenant: "inactive",
          active: "active",
          erased: "inactive",
          "missing-user": "inactive",
          future: "inactive",
          ended: "inactive",
          mixed: "active",
          "no-email": "active",
        },
      );
    },
  );
});

test("ending a membership never patches another unit or a missing row", async () => {
  await withCore(
    {
      "/organizations/org-a": {
        id: "org-a",
        name: "Building A",
        address: null,
        units: [{ id: "unit-a", number: "1A", name: null }],
      },
      "/organizations/org-a/memberships": [
        membership("membership-a", "unit-a"),
      ],
    },
    async (requests) => {
      await assert.rejects(
        endUnitMembership(viewerMemberships, "unit-a", "membership-other", {}),
        (error: unknown) =>
          error instanceof ApiError && error.status === 404,
      );
      assert.equal(
        requests.some((request) => request.startsWith("PATCH ")),
        false,
      );
    },
  );
});

test("ending a membership never patches a membership from another unit", async () => {
  await withCore(
    {
      "/organizations/org-a": {
        id: "org-a",
        name: "Building A",
        address: null,
        units: [{ id: "unit-a", number: "1A", name: null }],
      },
      "/organizations/org-a/memberships": [
        membership("membership-b", "unit-b"),
      ],
    },
    async (requests) => {
      await assert.rejects(
        endUnitMembership(viewerMemberships, "unit-a", "membership-b", {}),
        (error: unknown) =>
          error instanceof ApiError && error.status === 404,
      );
      assert.equal(
        requests.some((request) => request.startsWith("PATCH ")),
        false,
      );
    },
  );
});

test("revoking an invitation never deletes another unit or a missing invite", async () => {
  await withCore(
    {
      "/organizations/org-a": {
        id: "org-a",
        name: "Building A",
        address: null,
        units: [{ id: "unit-a", number: "1A", name: null }],
      },
      "/organizations/org-a/invites": [
        {
          id: "invite-a",
          unitId: "unit-a",
          email: "resident@example.test",
          role: "OWNER",
          expiresAt: tomorrow,
          status: "PENDING",
        },
      ],
    },
    async (requests) => {
      await assert.rejects(
        revokeUnitInvite(viewerMemberships, "unit-a", "invite-other", {}),
        (error: unknown) =>
          error instanceof ApiError && error.status === 404,
      );
      assert.equal(
        requests.some((request) => request.startsWith("DELETE ")),
        false,
      );
    },
  );
});

test("revoking an invitation never deletes an invite from another unit", async () => {
  await withCore(
    {
      "/organizations/org-a": {
        id: "org-a",
        name: "Building A",
        address: null,
        units: [{ id: "unit-a", number: "1A", name: null }],
      },
      "/organizations/org-a/invites": [
        {
          id: "invite-b",
          unitId: "unit-b",
          email: "resident@example.test",
          role: "OWNER",
          expiresAt: tomorrow,
          status: "PENDING",
        },
      ],
    },
    async (requests) => {
      await assert.rejects(
        revokeUnitInvite(viewerMemberships, "unit-a", "invite-b", {}),
        (error: unknown) =>
          error instanceof ApiError && error.status === 404,
      );
      assert.equal(
        requests.some((request) => request.startsWith("DELETE ")),
        false,
      );
    },
  );
});

test("a unit is deleted only after it is found in a readable building", async () => {
  const responses = {
    "/organizations/org-a": {
      id: "org-a",
      name: "Building A",
      address: null,
      units: [{ id: "unit-1", name: null, number: "1" }],
    },
    "/units/unit-1": null,
  };

  await withCore(responses, async (requests) => {
    await deleteOrgUnit(viewerMemberships, "unit-1", { accessToken: "token" });
    assert.ok(requests.includes("DELETE http://core.test/units/unit-1"));
  });

  await withCore(responses, async (requests) => {
    await assert.rejects(
      deleteOrgUnit(viewerMemberships, "unit-foreign", { accessToken: "token" }),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
    assert.equal(requests.some((request) => request.startsWith("DELETE")), false);
  });
});

test("a deletion request goes to Core, and its answer comes back unchanged", async () => {
  const answer = { scheduledDeletionAt: "2026-12-01T00:00:00.000Z" };

  await withCore({ "/organizations/org-a": answer }, async (requests) => {
    const body = await requestOrganizationDeletion(viewerMemberships[0], {
      accessToken: "token",
    });
    assert.deepEqual(body, answer);
    assert.ok(requests.includes("DELETE http://core.test/organizations/org-a"));
  });
});
