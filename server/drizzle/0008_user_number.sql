-- Every person gets a unique random 7-digit user number. Existing rows are
-- backfilled here; new rows get one from server/utils/user-number.ts.
ALTER TABLE "users" ADD COLUMN "user_number" text;--> statement-breakpoint
DO $$
DECLARE r record; n text;
BEGIN
  FOR r IN SELECT id FROM "users" WHERE "user_number" IS NULL LOOP
    LOOP
      n := (1000000 + floor(random() * 9000000))::int::text;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM "users" WHERE "user_number" = n);
    END LOOP;
    UPDATE "users" SET "user_number" = n WHERE id = r.id;
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "user_number" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "users_user_number_idx" ON "users" USING btree ("user_number");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_user_number_check" CHECK ("users"."user_number" ~ '^[1-9][0-9]{6}$');
