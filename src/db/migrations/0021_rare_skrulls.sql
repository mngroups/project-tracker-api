CREATE TABLE "invoice_payment_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"order_id" varchar(50) NOT NULL,
	"gross_amount" bigint NOT NULL,
	"pph23_portion" bigint NOT NULL,
	"snap_token" text NOT NULL,
	"redirect_url" text NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"payment_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_payment_attempts_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "invoice_payment_attempts_mode_check" CHECK ("invoice_payment_attempts"."mode" in ('sandbox', 'production')),
	CONSTRAINT "invoice_payment_attempts_status_check" CHECK ("invoice_payment_attempts"."status" in ('pending', 'settled', 'expired', 'failed', 'refunded'))
);
--> statement-breakpoint
CREATE TABLE "org_payment_gateways" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" text DEFAULT 'midtrans' NOT NULL,
	"public_id" varchar(32) NOT NULL,
	"server_key_enc" text NOT NULL,
	"signature_key_enc" text NOT NULL,
	"client_key" varchar(200) NOT NULL,
	"mode" text NOT NULL,
	"connected_by" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_payment_gateways_org_id_unique" UNIQUE("org_id"),
	CONSTRAINT "org_payment_gateways_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "org_payment_gateways_provider_check" CHECK ("org_payment_gateways"."provider" in ('midtrans')),
	CONSTRAINT "org_payment_gateways_mode_check" CHECK ("org_payment_gateways"."mode" in ('sandbox', 'production'))
);
--> statement-breakpoint
ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "source" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "attempt_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "deleted_by" text;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "delete_reason" varchar(300);--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "pph23_slip_received_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "pph23_slip_marked_by" text;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "pph23_slip_attachment_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "pph23_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "pay_link_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "pay_token_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "pph23_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_payment_attempts" ADD CONSTRAINT "invoice_payment_attempts_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_payment_attempts_invoice_status_idx" ON "invoice_payment_attempts" USING btree ("invoice_id","status");--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_pph23_slip_attachment_id_attachments_id_fk" FOREIGN KEY ("pph23_slip_attachment_id") REFERENCES "public"."attachments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_payments_attempt_unique" ON "invoice_payments" USING btree ("attempt_id") WHERE "invoice_payments"."attempt_id" is not null;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_pay_token_hash_unique" UNIQUE("pay_token_hash");--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_source_check" CHECK ("invoice_payments"."source" in ('manual', 'midtrans'));--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_kind_check" CHECK ("email_outbox"."kind" in ('approval_request', 'invoice_issued', 'approval_reminder', 'invoice_reminder', 'weekly_summary', 'intake_submitted', 'project_created', 'online_payment_received', 'online_payment_alert'));