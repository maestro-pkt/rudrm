ALTER TABLE "content" ADD COLUMN "image_width" integer;--> statement-breakpoint
ALTER TABLE "content" ADD COLUMN "image_height" integer;--> statement-breakpoint
ALTER TABLE "segments" ADD COLUMN "tile_left" integer;--> statement-breakpoint
ALTER TABLE "segments" ADD COLUMN "tile_top" integer;--> statement-breakpoint
ALTER TABLE "segments" ADD COLUMN "tile_width" integer;--> statement-breakpoint
ALTER TABLE "segments" ADD COLUMN "tile_height" integer;