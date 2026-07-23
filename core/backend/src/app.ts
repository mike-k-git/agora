// core/backend/src/app.ts
import express from "express";
import { Pool } from "pg";

const app = express();
app.use(express.json());

let pool: Pool | null = null;

function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

app.get("/health", async (_req, res) => {
  let dbStatus = "ok";

  try {
    await getPool().query("SELECT 1");
  } catch (e) {
    dbStatus = `error: ${(e as Error).message}`;
  }

  const status = dbStatus === "ok" ? "ok" : "degraded";

  res.status(status === "ok" ? 200 : 503).json({
    status,
    service: "agora-core-backend",
    timestamp: new Date().toISOString(),
    db: dbStatus,
  });
});

export default app;
