ALTER TABLE "intake_links" DROP CONSTRAINT "intake_links_kind_check";--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "day_hours" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "intake_links_one_booking_idx" ON "intake_links" USING btree ("org_id") WHERE "intake_links"."kind" = 'booking' and "intake_links"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "intake_links" ADD CONSTRAINT "intake_links_kind_check" CHECK ("intake_links"."kind" in ('public', 'invite', 'website', 'booking'));