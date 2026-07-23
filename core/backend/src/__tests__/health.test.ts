// core/backend/src/__tests__/health.test.ts
import request from "supertest";
import app, { closePool } from "../app";

afterAll(async () => {
  await closePool();
});

describe("GET /health", () => {
  it("returns 200 with status ok when DB is reachable", async () => {
    const response = await request(app).get("/health");
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("ok");
    expect(response.body.service).toBe("agora-core-backend");
    expect(response.body.db).toBe("ok");
  });
});
