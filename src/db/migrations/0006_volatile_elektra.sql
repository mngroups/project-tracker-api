ALTER TABLE "projects" ADD COLUMN "intake_id" uuid;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "form_version" text DEFAULT 'discovery-v1' NOT NULL;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "answers" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "services" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_intake_id_intakes_id_fk" FOREIGN KEY ("intake_id") REFERENCES "public"."intakes"("id") ON DELETE set null ON UPDATE no action;