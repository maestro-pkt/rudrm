-- The enrol->enroll spelling rename (b86e9ca) renamed the table in code and in the
-- already-applied migrations 0014/0018 in place, stranding databases migrated before it.
-- Fresh databases reach the US names via 0014 and must skip every statement below, so each
-- rename is guarded by the old object's existence.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'device_enrolments')
     AND NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'device_enrollments') THEN
    ALTER TABLE "device_enrolments" RENAME TO "device_enrollments";
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enrolment_status') THEN
    ALTER TYPE "enrolment_status" RENAME TO "enrollment_status";
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'device_enrolments_key_fingerprint_idx') THEN
    ALTER INDEX "device_enrolments_key_fingerprint_idx" RENAME TO "device_enrollments_key_fingerprint_idx";
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'device_enrolments_decided_by_users_id_fk') THEN
    ALTER TABLE "device_enrollments" RENAME CONSTRAINT "device_enrolments_decided_by_users_id_fk" TO "device_enrollments_decided_by_users_id_fk";
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'device_enrolments_device_id_devices_id_fk') THEN
    ALTER TABLE "device_enrollments" RENAME CONSTRAINT "device_enrolments_device_id_devices_id_fk" TO "device_enrollments_device_id_devices_id_fk";
  END IF;
END $$;
