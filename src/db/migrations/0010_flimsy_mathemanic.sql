CREATE TABLE "document_counters" (
	"org_id" uuid NOT NULL,
	"doc_type" text NOT NULL,
	"year" integer NOT NULL,
	"last" integer NOT NULL,
	CONSTRAINT "document_counters_org_id_doc_type_year_pk" PRIMARY KEY("org_id","doc_type","year")
);
--> statement-breakpoint
CREATE TABLE "document_letterheads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"doc_type" text,
	"s3_key" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"layout" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_letterheads_org_type_unique" UNIQUE NULLS NOT DISTINCT("org_id","doc_type")
);
--> statement-breakpoint
CREATE TABLE "invoice_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"description" varchar(300) NOT NULL,
	"qty" integer NOT NULL,
	"unit_price" bigint NOT NULL,
	"amount" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoice_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"amount_received" bigint NOT NULL,
	"pph23_withheld" bigint DEFAULT 0 NOT NULL,
	"reference" varchar(200) DEFAULT '' NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"term_id" uuid,
	"number" varchar(40),
	"status" text DEFAULT 'draft' NOT NULL,
	"issue_date" date,
	"due_date" date,
	"subtotal" bigint NOT NULL,
	"dpp" bigint NOT NULL,
	"ppn" bigint NOT NULL,
	"total" bigint NOT NULL,
	"ppn_enabled" boolean NOT NULL,
	"notes" varchar(1000) DEFAULT '' NOT NULL,
	"snapshot" jsonb,
	"issued_by" text,
	"voided_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_org_number_unique" UNIQUE("org_id","number"),
	CONSTRAINT "invoices_status_check" CHECK ("invoices"."status" in ('draft', 'issued', 'partially_paid', 'paid', 'void'))
);
--> statement-breakpoint
CREATE TABLE "org_billing_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"issuer_name" varchar(150) NOT NULL,
	"issuer_address" varchar(500) NOT NULL,
	"issuer_npwp" varchar(30),
	"issuer_phone" varchar(30),
	"issuer_email" varchar(254),
	"bank_name" varchar(100) NOT NULL,
	"bank_account" varchar(50) NOT NULL,
	"bank_holder" varchar(150) NOT NULL,
	"invoice_prefix" varchar(20) DEFAULT 'INV' NOT NULL,
	"default_due_days" integer DEFAULT 14 NOT NULL,
	"footer_note" varchar(500) DEFAULT '' NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_billing_profiles_org_id_unique" UNIQUE("org_id")
);
--> statement-breakpoint
CREATE TABLE "payment_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"label" varchar(100) NOT NULL,
	"amount" bigint NOT NULL,
	"percent" numeric(5, 2),
	"trigger" text NOT NULL,
	"milestone_id" uuid,
	"due_on" date,
	"period" varchar(7),
	"status" text DEFAULT 'scheduled' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_terms_project_period_unique" UNIQUE("project_id","period"),
	CONSTRAINT "payment_terms_trigger_check" CHECK ("payment_terms"."trigger" in ('project_start', 'project_completed', 'milestone_approved', 'date', 'manual')),
	CONSTRAINT "payment_terms_status_check" CHECK ("payment_terms"."status" in ('scheduled', 'invoiced', 'paid', 'cancelled')),
	CONSTRAINT "payment_terms_amount_check" CHECK ("payment_terms"."amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "activities" DROP CONSTRAINT "activities_type_check";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "contract_value" bigint;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "ppn_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "payment_scheme" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "billing_name" varchar(150);--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "billing_address" varchar(500);--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "billing_npwp" varchar(30);--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "billing_email" varchar(254);--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "retainer_amount" bigint;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "retainer_day" integer;--> statement-breakpoint
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_term_id_payment_terms_id_fk" FOREIGN KEY ("term_id") REFERENCES "public"."payment_terms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_terms" ADD CONSTRAINT "payment_terms_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_terms" ADD CONSTRAINT "payment_terms_milestone_id_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "public"."milestones"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_items_invoice_idx" ON "invoice_items" USING btree ("invoice_id","position");--> statement-breakpoint
CREATE INDEX "invoice_payments_invoice_idx" ON "invoice_payments" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_term_live_unique" ON "invoices" USING btree ("term_id") WHERE "invoices"."status" <> 'void';--> statement-breakpoint
CREATE INDEX "invoices_project_idx" ON "invoices" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "payment_terms_project_position_idx" ON "payment_terms" USING btree ("project_id","position");--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_type_check" CHECK ("activities"."type" in ('task_completed', 'task_reopened', 'milestone_started', 'milestone_submitted', 'milestone_approved', 'milestone_changes_requested', 'file_uploaded', 'note_posted', 'project_status_changed', 'project_health_changed', 'target_date_changed', 'project_created_from_intake', 'uat_scheduled', 'uat_scenario_failed', 'uat_completed', 'invoice_issued', 'invoice_voided', 'invoice_payment_recorded'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_retainer_day_check" CHECK ("projects"."retainer_day" between 1 and 28);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_payment_scheme_check" CHECK ("projects"."payment_scheme" in ('dp_terms', 'per_milestone', 'lump_sum', 'retainer', 'custom'));