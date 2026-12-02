CREATE TABLE "uat_scenarios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"task_id" uuid,
	"title" varchar(200) NOT NULL,
	"steps" varchar(1000) DEFAULT '' NOT NULL,
	"position" integer NOT NULL,
	"result" text DEFAULT 'untested' NOT NULL,
	"client_note" varchar(1000),
	"tested_by_name" text,
	"tested_at" timestamp with time zone,
	"followup_task_id" uuid,
	CONSTRAINT "uat_scenarios_result_check" CHECK ("uat_scenarios"."result" in ('untested', 'passed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "uat_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"milestone_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"duration_minutes" integer DEFAULT 60 NOT NULL,
	"meeting_url" varchar(500),
	"staging_url" varchar(500),
	"build_version" varchar(50),
	"review_until" date,
	"notes" varchar(2000) DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uat_sessions_status_check" CHECK ("uat_sessions"."status" in ('scheduled', 'in_review', 'passed', 'failed', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "activities" DROP CONSTRAINT "activities_type_check";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "staging_url" varchar(500);--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "staging_version" varchar(50);--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "uat_scenario_id" uuid;--> statement-breakpoint
ALTER TABLE "uat_scenarios" ADD CONSTRAINT "uat_scenarios_session_id_uat_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."uat_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uat_scenarios" ADD CONSTRAINT "uat_scenarios_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uat_scenarios" ADD CONSTRAINT "uat_scenarios_followup_task_id_tasks_id_fk" FOREIGN KEY ("followup_task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uat_sessions" ADD CONSTRAINT "uat_sessions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uat_sessions" ADD CONSTRAINT "uat_sessions_milestone_id_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "public"."milestones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uat_scenarios_session_position_idx" ON "uat_scenarios" USING btree ("session_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "uat_sessions_one_open_idx" ON "uat_sessions" USING btree ("milestone_id") WHERE "uat_sessions"."status" in ('scheduled', 'in_review');--> statement-breakpoint
CREATE UNIQUE INDEX "uat_sessions_milestone_round_idx" ON "uat_sessions" USING btree ("milestone_id","round");--> statement-breakpoint
CREATE INDEX "uat_sessions_org_starts_idx" ON "uat_sessions" USING btree ("org_id","starts_at");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_uat_scenario_id_uat_scenarios_id_fk" FOREIGN KEY ("uat_scenario_id") REFERENCES "public"."uat_scenarios"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_type_check" CHECK ("activities"."type" in ('task_completed', 'task_reopened', 'milestone_started', 'milestone_submitted', 'milestone_approved', 'milestone_changes_requested', 'file_uploaded', 'note_posted', 'project_status_changed', 'project_health_changed', 'target_date_changed', 'project_created_from_intake', 'uat_scheduled', 'uat_scenario_failed', 'uat_completed'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_source_check" CHECK ("tasks"."source" in ('uat'));