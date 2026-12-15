CREATE TYPE "public"."device_method" AS ENUM('machine_cert', 'approval', 'seed');--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "mldsa_spki_der" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "key_fingerprint" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "method" "device_method" DEFAULT 'seed' NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "machine_identity" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "devices_key_fingerprint_idx" ON "devices" USING btree ("key_fingerprint");--> statement-breakpoint
-- Hand-added: the keys move from each device's newest unrevoked certificate onto
-- its row. Already-enrolled devices keep working.
UPDATE "devices" d SET
  "mldsa_spki_der" = c."public_key_spki_der",
  "key_fingerprint" = upper(encode(sha256(decode(c."public_key_spki_der", 'base64')), 'hex'))
FROM (
  SELECT DISTINCT ON ("owner_id") "owner_id", "public_key_spki_der" FROM "certs"
  WHERE "owner_type" = 'device' AND "hierarchy" = 'pq' AND "revoked_at" IS NULL AND "public_key_spki_der" IS NOT NULL
  ORDER BY "owner_id", "created_at" DESC
) c
WHERE c."owner_id" = d."id";
