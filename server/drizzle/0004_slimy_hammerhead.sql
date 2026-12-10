ALTER TABLE "clip_grants" ADD COLUMN "tier" "tier" NOT NULL;--> statement-breakpoint
ALTER TABLE "clip_grants" ADD COLUMN "cert_fingerprint" text NOT NULL;--> statement-breakpoint
ALTER TABLE "clip_grants" ADD COLUMN "redeemed_by_device_id" uuid;--> statement-breakpoint
ALTER TABLE "clip_grants" ADD COLUMN "license_id" uuid;--> statement-breakpoint
ALTER TABLE "clip_grants" ADD CONSTRAINT "clip_grants_redeemed_by_device_id_devices_id_fk" FOREIGN KEY ("redeemed_by_device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clip_grants" ADD CONSTRAINT "clip_grants_license_id_licenses_id_fk" FOREIGN KEY ("license_id") REFERENCES "public"."licenses"("id") ON DELETE no action ON UPDATE no action;