CREATE TABLE "intake_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"intake_id" uuid NOT NULL,
	"s3_key" text NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intake_attachments_s3_key_unique" UNIQUE("s3_key")
);
--> statement-breakpoint
CREATE TABLE "intake_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL,
	"label" varchar(150) DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intake_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "intake_links_kind_check" CHECK ("intake_links"."kind" in ('public', 'invite'))
);
--> statement-breakpoint
CREATE TABLE "intakes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"company_name" varchar(150) DEFAULT '' NOT NULL,
	"contact_name" varchar(100) DEFAULT '' NOT NULL,
	"contact_email" varchar(254) DEFAULT '' NOT NULL,
	"contact_phone" varchar(30) DEFAULT '' NOT NULL,
	"contact_title" varchar(100) DEFAULT '' NOT NULL,
	"project_title" varchar(150) DEFAULT '' NOT NULL,
	"project_type" text DEFAULT '' NOT NULL,
	"goals" varchar(4000) DEFAULT '' NOT NULL,
	"scope" varchar(4000) DEFAULT '' NOT NULL,
	"target_users" varchar(2000) DEFAULT '' NOT NULL,
	"target_date" date,
	"budget_range" text,
	"references" varchar(2000) DEFAULT '' NOT NULL,
	"reject_reason" varchar(1000),
	"decided_by" text,
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"project_id" uuid,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intakes_status_check" CHECK ("intakes"."status" in ('draft', 'submitted', 'approved', 'rejected')),
	CONSTRAINT "intakes_budget_check" CHECK ("intakes"."budget_range" is null or "intakes"."budget_range" in ('lt_50jt', '50_150jt', '150_500jt', 'gt_500jt', 'belum_tahu'))
);
--> statement-breakpoint
ALTER TABLE "activities" DROP CONSTRAINT "activities_type_check";--> statement-breakpoint
ALTER TABLE "intake_attachments" ADD CONSTRAINT "intake_attachments_intake_id_intakes_id_fk" FOREIGN KEY ("intake_id") REFERENCES "public"."intakes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_link_id_intake_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."intake_links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "intake_attachments_intake_idx" ON "intake_attachments" USING btree ("intake_id");--> statement-breakpoint
CREATE UNIQUE INDEX "intake_links_one_public_idx" ON "intake_links" USING btree ("org_id") WHERE "intake_links"."kind" = 'public' and "intake_links"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "intake_links_org_created_idx" ON "intake_links" USING btree ("org_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "intakes_org_status_idx" ON "intakes" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "intakes_link_idx" ON "intakes" USING btree ("link_id");--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_type_check" CHECK ("activities"."type" in ('task_completed', 'task_reopened', 'milestone_started', 'milestone_submitted', 'milestone_approved', 'milestone_changes_requested', 'file_uploaded', 'note_posted', 'project_status_changed', 'project_health_changed', 'target_date_changed', 'project_created_from_intake'));