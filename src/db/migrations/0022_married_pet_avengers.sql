ALTER TABLE "org_payment_gateways" ADD COLUMN "disconnected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "org_payment_gateways" ADD COLUMN "previous_signature_key_enc" text;--> statement-breakpoint
ALTER TABLE "org_payment_gateways" ADD COLUMN "previous_key_until" timestamp with time zone;