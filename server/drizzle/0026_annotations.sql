CREATE TABLE "annotation_layers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"content_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"wrapped_dek" text NOT NULL,
	"last_accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "annotations" (
	"id" uuid NOT NULL,
	"layer_id" uuid NOT NULL,
	"seq" bigserial NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"ciphertext" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "annotations_layer_id_id_pk" PRIMARY KEY("layer_id","id")
);
--> statement-breakpoint
ALTER TABLE "policies" ADD COLUMN "can_annotate" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "annotation_layers" ADD CONSTRAINT "annotation_layers_content_id_content_id_fk" FOREIGN KEY ("content_id") REFERENCES "public"."content"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "annotation_layers" ADD CONSTRAINT "annotation_layers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "annotations" ADD CONSTRAINT "annotations_layer_id_annotation_layers_id_fk" FOREIGN KEY ("layer_id") REFERENCES "public"."annotation_layers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "annotation_layers_content_user_idx" ON "annotation_layers" USING btree ("content_id","user_id");--> statement-breakpoint
CREATE INDEX "annotation_layers_last_accessed_idx" ON "annotation_layers" USING btree ("last_accessed_at");