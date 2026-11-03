import { test } from "node:test";
import assert from "node:assert/strict";

import { QueryClient, QueryObserver } from "@tanstack/query-core";

import { queryKeys } from "@/lib/api/client";
import { invalidateAfterResidentChange } from "@/lib/api/unit-cache";

test("a resident change makes an open units list read again", async () => {
  const client = new QueryClient();
  let reads = 0;
  const observer = new QueryObserver(client, {
    queryKey: queryKeys.units,
    queryFn: async () => {
      reads += 1;
      return reads === 1 ? "old owner" : "new owner";
    },
    staleTime: 30_000,
  });
  const unsubscribe = observer.subscribe(() => {});

  try {
    await client.refetchQueries({ queryKey: queryKeys.units });
    assert.equal(reads, 1);
    assert.equal(client.getQueryData(queryKeys.units), "old owner");

    invalidateAfterResidentChange(client, "unit-1");
    await client.getQueryCache().find({ queryKey: queryKeys.units })?.promise;

    assert.equal(reads, 2);
    assert.equal(client.getQueryData(queryKeys.units), "new owner");
  } finally {
    unsubscribe();
    client.clear();
  }
});

test("a resident change marks everything that shows the unit as stale", () => {
  const client = new QueryClient();
  const keys = [
    queryKeys.units,
    queryKeys.unit("unit-1"),
    queryKeys.dashboard,
    queryKeys.notifications,
  ];
  for (const key of keys) client.setQueryData(key, "cached");
  client.setQueryData(queryKeys.unit("unit-2"), "cached");

  invalidateAfterResidentChange(client, "unit-1");

  for (const key of keys) {
    assert.equal(client.getQueryState(key)?.isInvalidated, true, String(key));
  }
  client.clear();
});
