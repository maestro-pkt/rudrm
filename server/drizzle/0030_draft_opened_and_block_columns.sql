ALTER TABLE "draft_members" ADD COLUMN "opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "segments" ADD COLUMN "place" jsonb;