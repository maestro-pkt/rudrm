ALTER TYPE "public"."target_app" ADD VALUE 'outlook';--> statement-breakpoint
ALTER TABLE "policies" ADD COLUMN "can_clip_outlook" boolean DEFAULT false NOT NULL;