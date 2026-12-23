CREATE TABLE "calendar_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"google_email" varchar(254) NOT NULL,
	"refresh_token_enc" text NOT NULL,
	"calendar_id" text DEFAULT 'primary' NOT NULL,
	"work_days" integer[] DEFAULT '{1,2,3,4,5,6}'::int[] NOT NULL,
	"work_start" varchar(5) DEFAULT '09:00' NOT NULL,
	"work_end" varchar(5) DEFAULT '17:00' NOT NULL,
	"slot_minutes" integer DEFAULT 60 NOT NULL,
	"min_notice_hours" integer DEFAULT 24 NOT NULL,
	"horizon_days" integer DEFAULT 14 NOT NULL,
	"last_error" varchar(300),
	"connected_by" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_connections_org_id_unique" UNIQUE("org_id"),
	CONSTRAINT "calendar_connections_slot_minutes_check" CHECK ("calendar_connections"."slot_minutes" in (30, 45, 60, 90))
);
--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "meeting_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "meeting_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "calendar_event_id" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "booking_status" text;--> statement-breakpoint
CREATE UNIQUE INDEX "intakes_org_meeting_start_idx" ON "intakes" USING btree ("org_id","meeting_start") WHERE "intakes"."status" = 'submitted' and "intakes"."meeting_start" is not null;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_booking_status_check" CHECK ("intakes"."booking_status" is null or "intakes"."booking_status" in ('booked', 'failed'));