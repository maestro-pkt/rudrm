CREATE TYPE "public"."hardware_status" AS ENUM('unverified', 'verified', 'exempt');--> statement-breakpoint
ALTER TABLE "device_enrolments" ADD COLUMN "hardware" "hardware_status" DEFAULT 'unverified' NOT NULL;--> statement-breakpoint
ALTER TABLE "device_enrolments" ADD COLUMN "ak_public" text;--> statement-breakpoint
ALTER TABLE "device_enrolments" ADD COLUMN "ek_hash" text;--> statement-breakpoint
ALTER TABLE "device_enrolments" ADD COLUMN "ek_maker" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "hardware" "hardware_status" DEFAULT 'unverified' NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "ak_public" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "ek_hash" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "ek_maker" text;