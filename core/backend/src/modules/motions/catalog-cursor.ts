import { z } from "zod";

const cursor = z.object({
  v: z.literal(1), actor: z.uuid(), organization: z.uuid(),
  scope: z.enum(["drafts", "active", "past"]), after: z.uuid(),
}).strict();
type Cursor = z.infer<typeof cursor>;

export class InvalidMotionCursorError extends Error {}

// A bounded, versioned navigation value, not an authority token or snapshot.
// Every page independently applies current organisation and draft visibility.
export function encodeMotionCursor(value: Omit<Cursor, "v">): string {
  return Buffer.from(JSON.stringify({ v: 1, ...value })).toString("base64url");
}

export function decodeMotionCursor(token: string, context: Omit<Cursor, "v" | "after">): string {
  try {
    if (token.length > 1024 || !/^[A-Za-z0-9_-]+$/u.test(token)) throw new InvalidMotionCursorError();
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token) throw new InvalidMotionCursorError();
    const parsed = cursor.parse(JSON.parse(bytes.toString("utf8")));
    if (parsed.actor !== context.actor || parsed.organization !== context.organization || parsed.scope !== context.scope) {
      throw new InvalidMotionCursorError();
    }
    return parsed.after;
  } catch {
    throw new InvalidMotionCursorError();
  }
}
