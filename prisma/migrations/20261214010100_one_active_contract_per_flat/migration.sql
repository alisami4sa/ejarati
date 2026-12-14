BEGIN;

WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (
    PARTITION BY "flatId"
    ORDER BY "endDate" DESC, "createdAt" DESC, id DESC
  ) AS position
  FROM "Contract"
  WHERE status = 'active'
)
UPDATE "Contract" AS contract
SET status = 'inactive'
FROM ranked
WHERE contract.id = ranked.id AND ranked.position > 1;

CREATE UNIQUE INDEX "Contract_one_active_per_flat_idx"
ON "Contract" ("flatId")
WHERE status = 'active';

COMMIT;
