ALTER TABLE "reading_activity" DROP CONSTRAINT "reading_activity_content_id_user_id_segment_index_pk";--> statement-breakpoint
ALTER TABLE "reading_totals" DROP CONSTRAINT "reading_totals_content_id_user_id_pk";--> statement-breakpoint
ALTER TABLE "clip_grants" ADD COLUMN "content_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "content" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "content" ADD COLUMN "replaced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reading_activity" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "reading_totals" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "reading_activity" ADD CONSTRAINT "reading_activity_content_id_user_id_version_segment_index_pk" PRIMARY KEY("content_id","user_id","version","segment_index");--> statement-breakpoint
ALTER TABLE "reading_totals" ADD CONSTRAINT "reading_totals_content_id_user_id_version_pk" PRIMARY KEY("content_id","user_id","version");