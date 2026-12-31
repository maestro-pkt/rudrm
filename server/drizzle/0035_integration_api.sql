CREATE TABLE "reading_activity" (
	"content_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"segment_index" integer NOT NULL,
	"seconds" integer NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reading_activity_content_id_user_id_segment_index_pk" PRIMARY KEY("content_id","user_id","segment_index")
);
--> statement-breakpoint
CREATE TABLE "reading_totals" (
	"content_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"seconds" integer DEFAULT 0 NOT NULL,
	"last_report_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reading_totals_content_id_user_id_pk" PRIMARY KEY("content_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "content" ADD COLUMN "external_ref" text;--> statement-breakpoint
ALTER TABLE "reading_activity" ADD CONSTRAINT "reading_activity_content_id_content_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_activity" ADD CONSTRAINT "reading_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_totals" ADD CONSTRAINT "reading_totals_content_id_content_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_totals" ADD CONSTRAINT "reading_totals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_creator_external_ref_idx" ON "content" USING btree ("created_by","external_ref") WHERE "content"."deleted_at" is null;