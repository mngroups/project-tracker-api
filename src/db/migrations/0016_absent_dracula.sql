CREATE TABLE "lead_activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"body" varchar(2000) NOT NULL,
	"created_by" text NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_activities_kind_check" CHECK ("lead_activities"."kind" in ('note', 'stage_change', 'system'))
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"business_name" varchar(150) DEFAULT '' NOT NULL,
	"whatsapp" varchar(30) DEFAULT '' NOT NULL,
	"email" varchar(254) DEFAULT '' NOT NULL,
	"source" text DEFAULT 'lainnya' NOT NULL,
	"services" text[] DEFAULT '{}'::text[] NOT NULL,
	"platform" text,
	"stage" text DEFAULT 'new' NOT NULL,
	"lost_reason" varchar(500),
	"owner_id" text,
	"owner_name" text,
	"next_follow_up_on" date,
	"project_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leads_stage_check" CHECK ("leads"."stage" in ('new', 'contacted', 'discovery_scheduled', 'discovery_done', 'proposal', 'won', 'lost')),
	CONSTRAINT "leads_source_check" CHECK ("leads"."source" in ('website', 'instagram', 'referral', 'event', 'whatsapp', 'lainnya')),
	CONSTRAINT "leads_platform_check" CHECK ("leads"."platform" is null or "leads"."platform" in ('omza', 'shopify'))
);
--> statement-breakpoint
ALTER TABLE "intake_links" ADD COLUMN "lead_id" uuid;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "lead_id" uuid;--> statement-breakpoint
ALTER TABLE "lead_activities" ADD CONSTRAINT "lead_activities_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lead_activities_lead_idx" ON "lead_activities" USING btree ("lead_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "leads_org_stage_idx" ON "leads" USING btree ("org_id","stage");--> statement-breakpoint
CREATE INDEX "leads_org_follow_up_idx" ON "leads" USING btree ("org_id","next_follow_up_on");--> statement-breakpoint
CREATE INDEX "leads_org_updated_idx" ON "leads" USING btree ("org_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "intake_links" ADD CONSTRAINT "intake_links_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "intake_links_lead_idx" ON "intake_links" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "intakes_lead_idx" ON "intakes" USING btree ("lead_id");