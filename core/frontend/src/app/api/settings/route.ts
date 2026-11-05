import { noStore, withScope } from "@/lib/api/handler";
import { readSettings, saveProfile } from "@/lib/api/profile";

/** The account, and what it may do where. Holds one person's data, so nothing stores it. */
export async function GET() {
  // `withScope` rather than `withSession`: the page is about the account across
  // every building, not about the one currently selected.
  return noStore(await withScope((viewer) => readSettings(viewer)));
}

/** Changes the name parts that changed. Core's contract: `self-profile.md`. */
export async function PATCH(request: Request) {
  return noStore(
    await withScope(async (viewer) => {
      const input: unknown = await request.json().catch(() => null);
      return saveProfile(viewer, input);
    }),
  );
}
