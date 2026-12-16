DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'mcp_reader') THEN
    GRANT DELETE ON orders.medications TO mcp_reader;
  END IF;
END $$;
