ALTER TABLE "users" ALTER COLUMN "visible_mark_default" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "likeness_threshold" real;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "likeness_threshold" real;--> statement-breakpoint
-- The visible "AI" mark is now off unless someone turns it on. Before this, only the owner had
-- an account (private test mode), and they asked for it off.
UPDATE "users" SET "visible_mark_default" = false;
