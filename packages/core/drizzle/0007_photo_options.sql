ALTER TABLE "requests" ADD COLUMN "style" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "framing" text DEFAULT 'mix' NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "expression" text DEFAULT 'mix' NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "grain" boolean DEFAULT false NOT NULL;