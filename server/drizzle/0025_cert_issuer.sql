DROP INDEX "certs_hierarchy_serial_idx";--> statement-breakpoint
ALTER TABLE "certs" ADD COLUMN "issuer" text;--> statement-breakpoint
-- Certificates enrolled so far are from the one CA of each hierarchy, which make-pki.sh calls by the hierarchy's name.
UPDATE "certs" SET "issuer" = "hierarchy"::text;--> statement-breakpoint
ALTER TABLE "certs" ALTER COLUMN "issuer" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "certs_issuer_serial_idx" ON "certs" USING btree ("hierarchy","issuer","serial_number");