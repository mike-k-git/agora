import { withSessionFile } from "@/lib/api/handler";
import { authProvider } from "@/lib/auth/provider";

/** The name Core gives the file, so the saved file is the same either way. */
const FILE_NAME = "agora-account-export.json";

/**
 * Downloads the signed-in account's own data (GDPR, #124). A POST, not a GET: it
 * makes Core prepare a file and send a confirmation email, and it goes through
 * the same-site check every write here does.
 */
export async function POST() {
  return withSessionFile(FILE_NAME, (identity) => authProvider.exportAccount(identity));
}
