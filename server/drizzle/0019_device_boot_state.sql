ALTER TABLE "devices" ADD COLUMN "boot_pcr_digest" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "boot_problems" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "boot_reported_at" timestamp with time zone;