ALTER TABLE "account_erasure_deliveries"
    ADD COLUMN "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "attempt_count" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "last_error_code" VARCHAR(255);

DROP INDEX "account_erasure_deliveries_status_event_id_idx";

CREATE INDEX "account_erasure_deliveries_status_next_attempt_event_id_idx"
    ON "account_erasure_deliveries"("status", "next_attempt_at", "event_id");
