import { z } from "zod";
import { ApplicationError } from "../../errors/application-error";

const id = z.uuid();
const timestamp = z.iso.datetime({ precision: 6 }).refine((value) => !value.startsWith("0000-"));
export const publicationNoticeSchema = z.strictObject({
  id, type: z.literal("MOTION_PUBLISHED"), motionId: id, motionTitle: z.string().min(1).max(255), membershipId: id,
  organizationId: id, unitId: id, createdAt: timestamp, readAt: timestamp.nullable(),
});
export const noticeReadIdsSchema = z.array(z.uuid().transform((value) => value.toLowerCase())).min(1).max(50);
export type PublicationNotice = z.infer<typeof publicationNoticeSchema>;
const position = z.strictObject({ v: z.literal(1), actor: id, at: timestamp, id });
export type NoticePosition = Pick<z.infer<typeof position>, "at" | "id">;
export const NOTICE_PAGE_SIZE = 50;

export function encodeNoticeCursor(actor: string, after: NoticePosition): string {
  return Buffer.from(JSON.stringify({ v: 1, actor, ...after })).toString("base64url");
}

export function decodeNoticeCursor(token: string, actor: string): NoticePosition {
  try {
    if (token.length > 512 || !/^[A-Za-z0-9_-]+$/u.test(token)) throw new Error();
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token) throw new Error();
    const parsed = position.parse(JSON.parse(bytes.toString("utf8")));
    if (parsed.actor !== actor) throw new Error();
    return { at: parsed.at, id: parsed.id };
  } catch {
    throw new ApplicationError({ detail: "The request contains invalid input.", statusCode: 400 });
  }
}
