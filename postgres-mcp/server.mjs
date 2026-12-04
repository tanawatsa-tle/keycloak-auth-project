import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import pg from 'pg';
import { z } from 'zod';

const pool = new pg.Pool({
  host: process.env.PGHOST || '127.0.0.1',
  port: Number(process.env.PGPORT || 5434),
  database: process.env.PGDATABASE || 'my_database',
  user: process.env.PGUSER || 'mcp_reader',
  max: 2,
  connectionTimeoutMillis: 3000,
  statement_timeout: 5000,
  options: '-c search_path=pg_catalog',
});

pool.on('error', (error) => console.error('PostgreSQL connection error:', error.code));

const server = new McpServer({ name: 'postgres-local', version: '1.0.0' });
const annotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
const allowedTables = `
  SELECT table_schema, table_name
  FROM information_schema.tables
  WHERE table_schema IN ('public', 'mcp_workspace')
    AND table_type = 'BASE TABLE'
    AND pg_catalog.has_table_privilege(
      pg_catalog.format('%I.%I', table_schema, table_name), 'SELECT'
    )
`;

function register(name, description, inputSchema, run, toolAnnotations = annotations) {
  server.registerTool(name, { description, inputSchema, annotations: toolAnnotations }, async (input) => {
    try {
      const json = JSON.stringify(await run(input));
      if (Buffer.byteLength(json) > 100_000) {
        throw new Error('Result exceeds 100 KB. Request fewer rows.');
      }
      return { content: [{ type: 'text', text: json }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
}

register('postgres_status', 'Check the PostgreSQL connection.', {}, async () => {
  const { rows } = await pool.query(
    "SELECT current_database() AS database, current_user AS role, current_setting('transaction_read_only') AS read_only"
  );
  return rows[0];
});

register('list_tables', 'List readable tables in public and mcp_workspace.', {}, async () => {
  const { rows } = await pool.query(`${allowedTables} ORDER BY table_schema, table_name`);
  return rows;
});

const identifier = z.string().min(1).refine(
  (name) => !name.includes('\0') && Buffer.byteLength(name) <= 63,
  'Use a PostgreSQL identifier of at most 63 bytes without NUL characters.'
);
const schemaName = z.enum(['public', 'mcp_workspace']);
const tableInput = { schema: schemaName.default('public'), table: identifier };
const qualifiedTable = (schema, table) => `${pg.escapeIdentifier(schema)}.${pg.escapeIdentifier(table)}`;

register('describe_table', 'Show columns of a readable table.', tableInput,
  async ({ schema, table }) => {
    const { rows } = await pool.query(`
      SELECT c.column_name, c.data_type, c.is_nullable
      FROM information_schema.columns AS c
      JOIN (${allowedTables}) AS t USING (table_schema, table_name)
      WHERE c.table_schema = $1 AND c.table_name = $2
      ORDER BY c.ordinal_position
    `, [schema, table]);
    return rows;
  }
);

register('read_table', 'Read a sample of up to 100 rows from a readable table.', {
  ...tableInput,
  limit: z.number().int().min(1).max(100).default(20),
}, async ({ schema, table, limit }) => {
  const { rowCount } = await pool.query(
    `${allowedTables} AND table_schema = $1 AND table_name = $2`, [schema, table]
  );
  if (!rowCount) throw new Error('Table is missing or SELECT access has not been granted.');

  const { rows } = await pool.query(
    `SELECT * FROM ${qualifiedTable(schema, table)} LIMIT $1`, [limit]
  );
  return rows;
});

const writeAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const columnTypes = z.enum(['text', 'integer', 'bigint', 'numeric', 'boolean', 'date', 'timestamptz', 'jsonb']);
const scalar = z.union([z.string(), z.number(), z.boolean()]);
const field = z.object({ column: identifier, value: scalar.nullable() });
const fields = z.array(field).min(1).max(50);

register('create_table', 'Create a table in mcp_workspace with an identity primary key named id.', {
  table: identifier,
  columns: z.array(z.object({ name: identifier, type: columnTypes })).min(1).max(50),
}, async ({ table, columns }) => {
  const definitions = columns.map(({ name, type }) => `${pg.escapeIdentifier(name)} ${type}`);
  await pool.query(`
    CREATE TABLE ${qualifiedTable('mcp_workspace', table)} (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      ${definitions.join(', ')}
    )
  `);
  return { schema: 'mcp_workspace', table };
}, writeAnnotations);

register('insert_row', 'Insert one row. Unspecified columns use their defaults.', {
  ...tableInput,
  fields,
}, async ({ schema, table, fields }) => {
  const columns = fields.map(({ column }) => pg.escapeIdentifier(column));
  const placeholders = fields.map((_, index) => `$${index + 1}`);
  const { rowCount } = await pool.query(
    `INSERT INTO ${qualifiedTable(schema, table)} (${columns.join(', ')})
     VALUES (${placeholders.join(', ')})`, fields.map(({ value }) => value)
  );
  return { inserted: rowCount };
}, writeAnnotations);

register('update_row', 'Update one row by its single-column primary key.', {
  ...tableInput,
  key: z.object({ column: identifier, value: scalar }),
  fields,
}, async ({ schema, table, key, fields }) => {
  const client = await pool.connect();
  let reusable = false;
  try {
    await client.query('BEGIN');
    // Keep the primary key definition stable until the update has finished.
    const target = qualifiedTable(schema, table);
    await client.query(`LOCK TABLE ${target} IN ROW EXCLUSIVE MODE`);
    const { rowCount } = await client.query(`
      SELECT 1
      FROM pg_index AS i
      JOIN pg_class AS t ON t.oid = i.indrelid
      JOIN pg_namespace AS n ON n.oid = t.relnamespace
      JOIN pg_attribute AS a ON a.attrelid = t.oid AND a.attnum = i.indkey[0]
      WHERE n.nspname = $1 AND t.relname = $2 AND a.attname = $3
        AND i.indisprimary AND i.indisvalid AND i.indnkeyatts = 1
        AND t.relkind IN ('r', 'p')
    `, [schema, table, key.column]);
    if (!rowCount) throw new Error('Provide the table’s single-column primary key.');

    const assignments = fields.map(({ column }, index) =>
      `${pg.escapeIdentifier(column)} = $${index + 1}`
    );
    const result = await client.query(
      `UPDATE ${target} SET ${assignments.join(', ')}
       WHERE ${pg.escapeIdentifier(key.column)} = $${fields.length + 1}`,
      [...fields.map(({ value }) => value), key.value]
    );
    if (result.rowCount > 1) throw new Error('More than one row matched. Update rolled back.');
    await client.query('COMMIT');
    reusable = true;
    return { updated: result.rowCount };
  } catch (error) {
    await client.query('ROLLBACK');
    reusable = true;
    throw error;
  } finally {
    client.release(!reusable);
  }
}, { ...writeAnnotations, destructiveHint: true });

server.onclose = () => { void pool.end(); };
await server.connect(new StdioServerTransport());
