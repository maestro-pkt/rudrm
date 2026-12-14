CREATE TYPE "public"."enrolment_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TABLE "device_enrolments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"mldsa_spki_der" text NOT NULL,
	"tpm_spki_der" text NOT NULL,
	"key_fingerprint" text NOT NULL,
	"machine_identity" text,
	"reason" text,
	"status" "enrolment_status" DEFAULT 'pending' NOT NULL,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid
);
--> statement-breakpoint
ALTER TABLE "device_enrolments" ADD CONSTRAINT "device_enrolments_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_enrolments" ADD CONSTRAINT "device_enrolments_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "device_enrolments_key_fingerprint_idx" ON "device_enrolments" USING btree ("key_fingerprint");