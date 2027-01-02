-- The database role of the Wave worker. Run by scripts/setup-wave.sh, which sets the psql
-- variable wave_password. Safe to run again.
--
-- The worker sends what the server queued and notes how it went. It cannot see expenses, users
-- or anything else, and cannot change what is to be sent.

SELECT 'CREATE ROLE flock_wave' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'flock_wave') \gexec

ALTER ROLE flock_wave WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
    CONNECTION LIMIT 5 PASSWORD :'wave_password';
ALTER ROLE flock_wave SET statement_timeout = '30s';

-- Start from nothing, so that running this again also takes away
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM flock_wave;
GRANT USAGE ON SCHEMA public TO flock_wave;

GRANT SELECT ON wave_records TO flock_wave;
GRANT UPDATE (state, wave_transaction_id, error, updated_at, sent_at) ON wave_records TO flock_wave;
GRANT SELECT, INSERT, UPDATE ON wave_accounts, wave_sync TO flock_wave;
