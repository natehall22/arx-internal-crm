-- Minimal schema for the pipeline tickers DB test (and the jest parity test). Drops schemas public and arx_private.
DROP SCHEMA public CASCADE; CREATE SCHEMA public;
DROP SCHEMA IF EXISTS arx_private CASCADE; CREATE SCHEMA arx_private;
DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE users (id uuid PRIMARY KEY, org_id uuid, manager_user_id uuid, active boolean DEFAULT true);
CREATE TABLE customers (id uuid PRIMARY KEY, org_id uuid, category text);
CREATE TABLE leads (id uuid PRIMARY KEY, org_id uuid, closer_user_id uuid, owner_user_id uuid, status text DEFAULT 'new', channel text, category text,
  homeowner_name text, phone text, email text, source text, source_type text, inspection_scheduled_at timestamptz, inspection_scheduled_for timestamptz,
  created_at timestamptz DEFAULT now());
CREATE TABLE opportunities (id uuid PRIMARY KEY, org_id uuid, lead_id uuid, customer_id uuid, owner_user_id uuid, setter_user_id uuid, assigned_user_id uuid,
  status text DEFAULT 'open', inspection_outcome_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE scheduled_appointments (id uuid PRIMARY KEY, org_id uuid, lead_id uuid, opportunity_id uuid, closer_user_id uuid, status text DEFAULT 'scheduled', created_at timestamptz DEFAULT now());
CREATE TABLE proposals (id uuid PRIMARY KEY, org_id uuid, opportunity_id uuid, status text DEFAULT 'draft', sent_at timestamptz, pdf_generated_at timestamptz, created_at timestamptz DEFAULT now());
CREATE TABLE order_form_contracts (id uuid PRIMARY KEY, org_id uuid, opportunity_id uuid, status text, agreement_type text, customer_signed_at timestamptz, updated_at timestamptz DEFAULT now());
\i supabase/migrations/202610290040_lead_in_pipeline_definer.sql
\i supabase/migrations/202612030120_deal_scope_team.sql
\i supabase/migrations/202612040020_pipeline_leads_view.sql
\i supabase/migrations/202612040030_pipeline_tickers.sql
\i supabase/migrations/202612240090_stage_saved_quote.sql
