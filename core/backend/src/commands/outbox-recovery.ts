import { createDatabaseClient } from "../database/prisma";
import { createRecoveryRepository } from "../modules/delivery/recovery-repository";
import { runRecoveryCli } from "../modules/delivery/recovery-cli";
import { createMotionCancellationRepository } from "../modules/motions/operator-cancellation";

void runRecoveryCli(process.argv.slice(2), {
  connect: () => {
    const url = process.env.DATABASE_URL ?? process.env.CORE_DATABASE_URL;
    if (!url) throw new Error("Recovery database configuration is unavailable");
    const database = createDatabaseClient(url);
    return { repository: createRecoveryRepository(database.prisma), motionCancellation: createMotionCancellationRepository(database.prisma), disconnect: () => database.disconnect() };
  },
  executionContext: () => {
    if (!process.geteuid || !process.getegid) throw new Error("Recovery requires Unix execution context");
    return { uid: process.geteuid(), gid: process.getegid() };
  },
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
}).then((code) => { process.exitCode = code; }).catch(() => {
  process.stderr.write('{"ok":false,"error":"recovery_failed"}\n');
  process.exitCode = 1;
});
