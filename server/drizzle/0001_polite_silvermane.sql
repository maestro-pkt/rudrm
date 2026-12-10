DROP INDEX "certs_serial_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "certs_hierarchy_serial_idx" ON "certs" USING btree ("hierarchy","serial_number");