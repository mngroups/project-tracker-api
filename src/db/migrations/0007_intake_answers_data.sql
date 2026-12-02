-- Moves the old free-text intake columns into `answers` (the Discovery form) where the mapping is obvious.
-- Budget ranges changed, and the old goals/scope do not map onto the new multi-choice questions,
-- so those stay free text under vision / needs_detail. Rows already holding answers are left alone.
UPDATE "intakes" SET
  "services" = CASE "project_type"
    WHEN 'website' THEN ARRAY['website']
    WHEN 'pengembangan-aplikasi' THEN ARRAY['mobile_app']
    ELSE '{}'::text[]
  END,
  "answers" = jsonb_strip_nulls(jsonb_build_object(
    'business_name', nullif("company_name", ''),
    'contact_name', nullif("contact_name", ''),
    'email', nullif("contact_email", ''),
    'whatsapp', nullif("contact_phone", ''),
    'job_title', nullif("contact_title", ''),
    'vision', nullif("goals", ''),
    'needs_detail', nullif("scope", ''),
    'audience_traits', nullif("target_users", ''),
    'references', nullif("references", ''),
    'services', CASE "project_type"
      WHEN 'website' THEN to_jsonb(ARRAY['website'])
      WHEN 'pengembangan-aplikasi' THEN to_jsonb(ARRAY['mobile_app'])
      ELSE NULL
    END,
    'target_launch', CASE WHEN "target_date" IS NULL THEN NULL
      ELSE jsonb_build_object('flexible', false, 'date', "target_date"::text) END
  ))
WHERE "answers" = '{}'::jsonb;--> statement-breakpoint
UPDATE "projects" p SET "intake_id" = i."id" FROM "intakes" i WHERE i."project_id" = p."id" AND p."intake_id" IS NULL;
