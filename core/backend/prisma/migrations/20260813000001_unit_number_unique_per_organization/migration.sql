-- Refuse to fold already-duplicated unit numbers into the new invariant.
BEGIN;

LOCK TABLE "units" IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "units"
        WHERE "number" IS NOT NULL
        GROUP BY "organization_id", "number"
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'organizations slice found duplicate unit numbers within one organization'
            USING HINT = 'Remediate the data, then run prisma migrate resolve --rolled-back 20260813000001_unit_number_unique_per_organization before retrying.';
    END IF;
END $$;

-- CreateIndex
CREATE UNIQUE INDEX "units_organization_id_number_key"
ON "units"("organization_id", "number");

COMMIT;
