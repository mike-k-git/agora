// Test-only reference consumer, NOT the frontend/BFF adapter or a public client.
// Transport loss cannot establish rollback; never retry a mutation automatically.
export interface ReferenceResponse { status: number; body: unknown; noStore: boolean }
export type ReferenceTransport = (method: "GET" | "POST" | "PATCH", path: string, body?: object) => Promise<ReferenceResponse>;
export type MutationObservation =
  | { kind: "response"; response: ReferenceResponse }
  | { kind: "uncertain"; motionId: string | null; readBack: ReferenceResponse | null };

export function createMotionReferenceConsumer(transport: ReferenceTransport) {
  return {
    async mutate(method: "POST" | "PATCH", path: string, body: object, motionId: string | null): Promise<MutationObservation> {
      try { return { kind: "response", response: await transport(method, path, body) }; }
      catch {
        // Read-back is current metadata, not proof this particular mutation won.
        let readBack: ReferenceResponse | null = null;
        if (motionId !== null) {
          try { readBack = await transport("GET", `/motions/${motionId}`); } catch { /* still uncertain */ }
        }
        return { kind: "uncertain", motionId, readBack };
      }
    },
    async page(organizationId: string, scope: "drafts" | "active" | "past", cursor: string | null = null, limit = 50) {
      // Context is supplied for EVERY request. No global cursor or implicit org.
      const query = new URLSearchParams({ organizationId, scope, limit: String(limit) });
      if (cursor !== null) query.set("cursor", cursor);
      return transport("GET", `/motions?${query}`);
    },
  };
}
