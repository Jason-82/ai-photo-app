ALTER TABLE "requests" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;