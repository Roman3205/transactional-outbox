TRUNCATE "idempotency_records";
ALTER TABLE "idempotency_records" RENAME COLUMN "key" TO "key_hash";
ALTER TABLE "idempotency_records" ALTER COLUMN "response" TYPE TEXT USING "response"::text;
