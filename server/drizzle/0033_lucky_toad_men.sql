CREATE TABLE "device_nonces" (
	"nonce" text PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"pool" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
