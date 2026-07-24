// TEMP: written by hand until the backend ships an OpenAPI spec to generate from.
// Do not hand-extend this file with speculative fields — only add what a
// screen actually consumes right now.

export type UnitRole = "OWNER" | "TENANT" | null;

export type AuthIdentity = {
  userId: string;
  name: string;
  isAdmin: boolean;
  unitRole: UnitRole;
  unit: string | null;
  orgName: string;
};

export function isAuthIdentity(payload: unknown): payload is AuthIdentity {
  return (
    typeof payload === "object" &&
    payload !== null &&
    typeof (payload as AuthIdentity).userId === "string" &&
    typeof (payload as AuthIdentity).isAdmin === "boolean"
  );
}
