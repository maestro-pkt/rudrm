ALTER TYPE "public"."segment_kind" ADD VALUE 'page_text';--> statement-breakpoint
ALTER TABLE "content" ADD COLUMN "page_setup" jsonb;