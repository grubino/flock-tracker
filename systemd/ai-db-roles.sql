-- The two database roles of the AI worker. Run by scripts/setup-ai.sh, which sets the psql
-- variables ai_password and query_password. Safe to run again.
--
--   flock_ai     records receipt readings
--   flock_ai_ro  runs the SQL the model writes: reads the farm's records and nothing else
--
-- Tables added later are closed to both until they are listed here.

SELECT 'CREATE ROLE flock_ai' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'flock_ai') \gexec
SELECT 'CREATE ROLE flock_ai_ro' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'flock_ai_ro') \gexec

ALTER ROLE flock_ai WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
    CONNECTION LIMIT 5 PASSWORD :'ai_password';
ALTER ROLE flock_ai_ro WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
    CONNECTION LIMIT 3 PASSWORD :'query_password';

ALTER ROLE flock_ai SET statement_timeout = '30s';
ALTER ROLE flock_ai_ro SET statement_timeout = '10s';
ALTER ROLE flock_ai_ro SET default_transaction_read_only = on;
-- Only a superuser can change this one, so a query cannot lift it
ALTER ROLE flock_ai_ro SET temp_file_limit = '256MB';

-- Start from nothing, so that running this again also takes away
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM flock_ai, flock_ai_ro;
GRANT USAGE ON SCHEMA public TO flock_ai, flock_ai_ro;

GRANT SELECT ON receipts, vendors, batch_receipt_uploads, batch_receipt_items TO flock_ai;
GRANT UPDATE (extracted_data, updated_at) ON receipts TO flock_ai;
GRANT UPDATE (status, error_message, llm_attempts, updated_at) ON batch_receipt_items TO flock_ai;
GRANT UPDATE (status, processed_count, success_count, error_count, updated_at)
    ON batch_receipt_uploads TO flock_ai;

-- The same list as TABLES in backend/app/ai/questions.py
GRANT SELECT ON
    animals, breeds, animal_breed_components, events, locations,
    care_schedules, care_schedule_animals, care_completions,
    expenses, expense_line_items, vendors, products, necropsy_reports
TO flock_ai_ro;
