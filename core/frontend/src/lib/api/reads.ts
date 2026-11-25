import "server-only";

import {
  fetchEstateSummary,
  fetchOrgUnits,
  fetchUnitDetail,
  readableBuildings,
} from "@/lib/api/core-units";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { byBuildingThen, compareRecordNumber } from "@/lib/api/ordering";
import type {
  ClauseDetail,
  ClauseSummary,
  DashboardSummary,
  EstateSummary,
  Proposal,
  SearchResult,
  UnitDetail,
  UnitSummary,
} from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import type { ScopedViewer } from "@/lib/auth/viewer";
import * as store from "@/lib/mock/store";

/**
 * The reads behind the signed-in pages, one function per Route Handler.
 *
 * Each is what its `GET` handler runs inside `withScope`, moved here so that a
 * page render can run the very same read (`src/lib/api/render.ts`). One read,
 * two callers: the HTML the server sends and the JSON the browser fetches later
 * cannot disagree. The comments on why each read is shaped as it is stay on the
 * Route Handlers.
 */

export async function readDashboard(viewer: ScopedViewer): Promise<DashboardSummary> {
  if (mockDataEnabled()) return store.getDashboard(viewer);
  return proxyJson<DashboardSummary>("/dashboard", await upstreamAuth(viewer));
}

export async function readEstate(viewer: ScopedViewer): Promise<EstateSummary[]> {
  if (mockDataEnabled()) return store.estateSummary(viewer);
  return fetchEstateSummary(readableBuildings(viewer), await upstreamAuth(viewer));
}

export async function readUnits(viewer: ScopedViewer): Promise<UnitSummary[]> {
  if (mockDataEnabled()) return store.listUnits(viewer);

  const auth = await upstreamAuth(viewer);
  const perBuilding = await Promise.all(
    readableBuildings(viewer).map((membership) => fetchOrgUnits(membership, auth)),
  );

  return byBuildingThen<UnitSummary>(perBuilding.flat(), (a, b) =>
    compareRecordNumber(a.unitNumber, b.unitNumber),
  );
}

export async function readUnit(viewer: ScopedViewer, unitId: string): Promise<UnitDetail> {
  if (mockDataEnabled()) return store.getUnit(viewer, unitId);
  return fetchUnitDetail(readableBuildings(viewer), unitId, await upstreamAuth(viewer));
}

export async function readClauses(
  viewer: ScopedViewer,
  includeRepealed: boolean,
): Promise<ClauseSummary[]> {
  if (mockDataEnabled()) return store.listClauses(viewer, includeRepealed);
  return proxyJson<ClauseSummary[]>(
    `/bylaws?includeRepealed=${includeRepealed}`,
    await upstreamAuth(viewer),
  );
}

export async function readClause(viewer: ScopedViewer, clauseId: string): Promise<ClauseDetail> {
  if (mockDataEnabled()) return store.getClause(viewer, clauseId);
  return proxyJson<ClauseDetail>(
    `/bylaws/${encodeURIComponent(clauseId)}`,
    await upstreamAuth(viewer),
  );
}

export async function readProposals(
  viewer: ScopedViewer,
  status: "open" | "archived",
): Promise<Proposal[]> {
  if (mockDataEnabled()) return store.listProposals(viewer, status);
  return proxyJson<Proposal[]>(`/proposals?status=${status}`, await upstreamAuth(viewer));
}

export async function readProposal(viewer: ScopedViewer, proposalId: string): Promise<Proposal> {
  if (mockDataEnabled()) return store.getProposal(viewer, proposalId);
  return proxyJson<Proposal>(
    `/proposals/${encodeURIComponent(proposalId)}`,
    await upstreamAuth(viewer),
  );
}

export async function readSearch(viewer: ScopedViewer, query: string): Promise<SearchResult[]> {
  if (mockDataEnabled()) return store.search(viewer, query);
  return proxyJson<SearchResult[]>(
    `/search?q=${encodeURIComponent(query)}`,
    await upstreamAuth(viewer),
  );
}
