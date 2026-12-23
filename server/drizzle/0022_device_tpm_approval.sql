ALTER TYPE "public"."device_method" ADD VALUE 'tpm';--> statement-breakpoint
ALTER TABLE "device_enrollments" ALTER COLUMN "tpm_spki_der" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "device_enrollments" ADD COLUMN "attestation_failed" boolean DEFAULT false NOT NULL;