ALTER TYPE "public"."content_type" ADD VALUE 'document';--> statement-breakpoint
ALTER TYPE "public"."segment_kind" ADD VALUE 'rich_text';--> statement-breakpoint
ALTER TABLE "segments" ADD COLUMN "block_index" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "can_create" boolean DEFAULT true NOT NULL;