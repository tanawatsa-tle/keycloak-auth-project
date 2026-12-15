CREATE TABLE emr.portal_profiles (
  subject text PRIMARY KEY,
  phone_cipher text NOT NULL,
  birth_date_cipher text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'mcp_reader') THEN
    GRANT SELECT, INSERT, UPDATE(phone_cipher) ON emr.portal_profiles TO mcp_reader;
  END IF;
END $$;
