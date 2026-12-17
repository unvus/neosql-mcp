import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../../src/mcp/server.js';
import { mcpSessionId } from '../../src/mcp/session.js';

describe('createServer', () => {
  let client: Client | undefined;

  afterEach(async () => {
    if (client) {
      await client.close();
      client = undefined;
    }
  });

  const connectClientToServer = async () => {
    const server = createServer();
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);

    client = new Client({ name: 'test-client', version: '0.0.0' });
    await client.connect(clientTransport);
    return { server };
  };

  it('exposes the ping tool in tools/list', async () => {
    await connectClientToServer();
    const result = await client!.listTools();
    const toolNames = result.tools.map((t) => t.name);
    expect(toolNames).toContain('ping');
  });

  it('reports the package version in the MCP initialization response', async () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    await connectClientToServer();

    expect(client!.getServerVersion()).toEqual({
      name: 'neosql-mcp',
      version: manifest.version,
    });
  });

  it('returns "pong" when the ping tool is called', async () => {
    await connectClientToServer();
    const result = await client!.callTool({ name: 'ping', arguments: {} });

    expect(result.isError).not.toBe(true);
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content).toHaveLength(1);
    expect(content[0]?.type).toBe('text');
    expect(content[0]?.text).toBe('pong');
  });

  it('returns the process-scoped mcpSessionId when get-mcp-session-id is called', async () => {
    await connectClientToServer();
    const first = await client!.callTool({ name: 'get-mcp-session-id', arguments: {} });
    const second = await client!.callTool({ name: 'get-mcp-session-id', arguments: {} });

    expect(first.isError).not.toBe(true);
    expect(second.isError).not.toBe(true);
    const firstContent = first.content as Array<{ type: string; text?: string }>;
    const secondContent = second.content as Array<{ type: string; text?: string }>;
    expect(firstContent[0]?.text).toBe(mcpSessionId);
    expect(secondContent[0]?.text).toBe(mcpSessionId);
    expect(firstContent[0]?.text).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('exposes upstream-backed tools plus local tools in tools/list', async () => {
    await connectClientToServer();
    const result = await client!.listTools();
    const toolNames = new Set(result.tools.map((t) => t.name));
    expect(toolNames).toEqual(
      new Set([
        'ping',
        'get-mcp-session-id',
        'list-projects',
        'create-project',
        'generate-code',
        'list-connections',
        'list-tables',
        'get-table-details',
        'get-data-standards',
        'standardize-names',
        'search-dictionary',
        'get-context-help',
        'erd-create-tables',
        'erd-modify-tables',
        'execute-query',
      ]),
    );

    const toolTitles = new Map(result.tools.map((t) => [t.name, t.title]));
    expect(Object.fromEntries(toolTitles)).toMatchObject({
      ping: 'Ping',
      'get-mcp-session-id': 'Get MCP Session ID',
      'list-projects': 'List Projects',
      'create-project': 'Create Project',
      'generate-code': 'Generate Code',
      'list-connections': 'List Connections',
      'list-tables': 'List Tables',
      'get-table-details': 'Get Table Details',
      'get-data-standards': 'Get Data Standards',
      'standardize-names': 'Standardize Names',
      'search-dictionary': 'Search Dictionary',
      'get-context-help': 'Get Context Help',
      'erd-create-tables': 'ERD Create Tables',
      'erd-modify-tables': 'ERD Modify Tables',
      'execute-query': 'Execute Query',
    });
    expect(toolNames.has('create-tables')).toBe(false);
    expect(toolNames.has('modify-tables')).toBe(false);
  });

  it('declares readOnlyHint true for the ten read-only tools', async () => {
    await connectClientToServer();
    const { tools } = await client!.listTools();
    const readOnlyTools = tools.filter((tool) => tool.annotations?.readOnlyHint === true);

    expect(readOnlyTools.map((tool) => tool.name).sort()).toEqual([
      'get-context-help',
      'get-data-standards',
      'get-mcp-session-id',
      'get-table-details',
      'list-connections',
      'list-projects',
      'list-tables',
      'ping',
      'search-dictionary',
      'standardize-names',
    ]);
    for (const tool of readOnlyTools) {
      expect(tool.annotations, tool.name).not.toHaveProperty('destructiveHint');
    }
  });

  it('declares destructiveHint true for execute-query, generate-code, and erd-modify-tables', async () => {
    await connectClientToServer();
    const { tools } = await client!.listTools();
    const destructiveTools = tools.filter((tool) => tool.annotations?.destructiveHint === true);

    expect(destructiveTools.map((tool) => tool.name).sort()).toEqual([
      'erd-modify-tables',
      'execute-query',
      'generate-code',
    ]);
    for (const tool of destructiveTools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(false);
    }
  });

  it.each(['erd-create-tables', 'create-project'])(
    'declares readOnlyHint false and destructiveHint false for %s',
    async (toolName) => {
      await connectClientToServer();
      const { tools } = await client!.listTools();
      const tool = tools.find((candidate) => candidate.name === toolName);

      expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    },
  );

  it('declares openWorldHint false for every tool', async () => {
    await connectClientToServer();
    const { tools } = await client!.listTools();

    for (const tool of tools) {
      expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
    }
  });

  it('declares readOnlyHint for every registered tool', async () => {
    await connectClientToServer();
    const { tools } = await client!.listTools();

    for (const tool of tools) {
      expect(typeof tool.annotations?.readOnlyHint, tool.name).toBe('boolean');
    }
  });

  it('matches annotations.title to the top-level title for every tool', async () => {
    await connectClientToServer();
    const { tools } = await client!.listTools();

    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.annotations?.title, tool.name).toBe(tool.title);
    }
  });

  it('모든 tool description 은 문자열 연결 사고 없이 온전해야 한다', async () => {
    await connectClientToServer();
    const result = await client!.listTools();

    // 기대 문자열을 소스와 같은 방식으로 만들면 `'a' + + 'b'` 같은 사고를 잡지 못한다
    // (양쪽이 똑같이 깨진 값을 비교하게 됨). 값 자체의 성질을 본다.
    for (const tool of result.tools) {
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.description, tool.name).not.toMatch(/NaN|undefined|\[object Object\]/);
    }

    const executeQuery = result.tools.find((t) => t.name === 'execute-query');
    expect(executeQuery?.description).toContain('up to 200 rows');

    for (const toolName of ['erd-create-tables', 'erd-modify-tables']) {
      const tool = result.tools.find((candidate) => candidate.name === toolName);
      expect(tool?.description, toolName).toContain(
        'without executing SQL or changing the database',
      );
    }
  });

  it('exposes embedded-server ToolParam descriptions in tools/list', async () => {
    await connectClientToServer();
    const result = await client!.listTools();

    const expectedDescriptions: Record<string, Record<string, string>> = {
      'list-tables': {
        connectionId:
          'NeoSQL connection ID from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
        database:
          'MCP-enabled database name from list-connections. Use null for DBMSs without a database hierarchy. Provide it with connectionId and schema, or omit all three to use the active project Default.',
        schema:
          'MCP-enabled schema name from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
        search:
          'Search keyword to filter tables by name or comment (case-insensitive). If omitted, returns all tables.',
      },
      'get-table-details': {
        tableNames: 'List of table names to get details for (e.g. ["users", "orders", "products"])',
        connectionId:
          'NeoSQL connection ID from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
        database:
          'MCP-enabled database name from list-connections. Use null for DBMSs without a database hierarchy. Provide it with connectionId and schema, or omit all three to use the active project Default.',
        schema:
          'MCP-enabled schema name from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
      },
      'erd-create-tables': {
        tableDefinitions: 'Virtual table definitions to add to the ERD.',
        connectionId:
          'NeoSQL connection ID from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
        database:
          'MCP-enabled database name from list-connections. Use null for DBMSs without a database hierarchy. Provide it with connectionId and schema, or omit all three to use the active project Default.',
        schema:
          'MCP-enabled schema name from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
      },
      'erd-modify-tables': {
        alterations: 'Virtual table alterations to apply to the ERD model.',
        connectionId:
          'NeoSQL connection ID from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
        database:
          'MCP-enabled database name from list-connections. Use null for DBMSs without a database hierarchy. Provide it with connectionId and schema, or omit all three to use the active project Default.',
        schema:
          'MCP-enabled schema name from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
      },
      'execute-query': {
        sql: 'The SQL statement to execute. DDL is allowed but passes the NeoSQL approval gate.',
        connectionId:
          'NeoSQL connection ID from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
        database:
          'MCP-enabled database name from list-connections. Use null for DBMSs without a database hierarchy. Provide it with connectionId and schema, or omit all three to use the active project Default.',
        schema:
          'MCP-enabled schema name from list-connections. Provide connectionId, database, and schema together, or omit all three to use the active project Default.',
      },
    };

    for (const [toolName, parameterDescriptions] of Object.entries(expectedDescriptions)) {
      const tool = result.tools.find((t) => t.name === toolName);
      expect(tool, toolName).toBeDefined();
      const properties = tool!.inputSchema.properties as Record<string, { description?: string }>;

      for (const [parameterName, description] of Object.entries(parameterDescriptions)) {
        expect(properties[parameterName]?.description, `${toolName}.${parameterName}`).toBe(
          description,
        );
      }
    }
  });

  it('explains the manual transaction boundary for execute-query', async () => {
    await connectClientToServer();
    const result = await client!.listTools();
    const tool = result.tools.find((candidate) => candidate.name === 'execute-query');

    expect(tool?.description).toBe(
      'Execute a SQL query on the database through NeoSQL. ' +
        'Supports SELECT, INSERT, UPDATE, DELETE, EXPLAIN, and DDL statements. ' +
        'Not available for designOnly connections (no database connection info). ' +
        'DDL (CREATE, ALTER, DROP, TRUNCATE, ...) is subject to a NeoSQL-side approval gate: ' +
        'depending on the user policy it may run immediately, require the user to confirm a dialog in NeoSQL, ' +
        'or be rejected outright — the error message states which. ' +
        'Before sending DDL, or an UPDATE or DELETE without a WHERE clause, tell the user that a confirmation dialog may open ' +
        'in the NeoSQL Desktop app and that they need to approve it there within 45 seconds: ' +
        'this call waits for that answer, and nothing runs without it. ' +
        'Do not try to determine in advance whether DDL is permitted — no tool reports that. ' +
        'Issue the statement and read the outcome. ' +
        'If a DDL attempt is rejected, the message states whether it is a policy block (never retry), ' +
        'a user decline (ask the user before any further schema change), ' +
        'or an expired confirmation (retry at most once). Never retry DDL in a loop. ' +
        'SELECT and EXPLAIN return result rows (up to 200 rows). ' +
        'Provide connectionId, database, and schema together, or omit all three to use the active project Default. ' +
        'Optionally pass projectId (from list-projects or create-project) to target a project; NeoSQL Desktop opens it if needed. ' +
        'When a NeoSQL tool response indicates `autoCommit: false`, treat it as a user-configured safety policy. ' +
        'Do not arbitrarily finalize or cancel the open transaction, or attempt to bypass or change this policy.\n\n' +
        'You may execute transaction-control SQL only when the user has explicitly instructed when the transaction should be committed or rolled back.\n\n' +
        'Without such explicit instruction, you must not take any action to finalize, cancel, bypass, or change the transaction or this policy. This includes, for example:\n' +
        '- execute COMMIT, ROLLBACK, or equivalent transaction-control SQL through tools such as execute-query;\n' +
        '- directly operate the NeoSQL Desktop UI to finalize the transaction using Commit/Rollback buttons or menu actions.\n\n' +
        'On failure, the error message contains the raw underlying DB error (e.g. `ORA-00904`, `SQLSTATE 42703`) — ' +
        'use it to diagnose and propose corrections; do not retry blindly.',
    );
  });

  it('exposes embedded-server-compatible required and nested parameter schemas', async () => {
    await connectClientToServer();
    const result = await client!.listTools();

    const generateCodeSchema = inputSchemaFor(result.tools, 'generate-code');
    expect(requiredFields(generateCodeSchema)).toEqual(['tableNames']);
    expect(propertySchema(generateCodeSchema, 'tableNames').minItems).toBe(1);
    expect(propertySchema(generateCodeSchema, 'tableNames')).not.toHaveProperty('maxItems');
    expect(generateCodeSchema.properties).not.toHaveProperty('templatePackId');

    const getTableDetailsSchema = inputSchemaFor(result.tools, 'get-table-details');
    expect(propertySchema(getTableDetailsSchema, 'tableNames').minItems).toBeUndefined();
    expect(allowsNull(propertySchema(getTableDetailsSchema, 'database'))).toBe(true);

    const executeQuerySchema = inputSchemaFor(result.tools, 'execute-query');
    expect(propertySchema(executeQuerySchema, 'sql').minLength).toBeUndefined();
    expect(allowsNull(propertySchema(executeQuerySchema, 'database'))).toBe(true);
    expect(executeQuerySchema.properties).not.toHaveProperty('autoCommit');

    const erdCreateSchema = inputSchemaFor(result.tools, 'erd-create-tables');
    expect(requiredFields(erdCreateSchema)).toEqual(['tableDefinitions']);
    expect(allowsNull(propertySchema(erdCreateSchema, 'database'))).toBe(true);
    expect(erdCreateSchema.properties).not.toHaveProperty('executeImmediately');

    const erdModifySchema = inputSchemaFor(result.tools, 'erd-modify-tables');
    expect(requiredFields(erdModifySchema)).toEqual(['alterations']);
    expect(allowsNull(propertySchema(erdModifySchema, 'database'))).toBe(true);
    expect(erdModifySchema.properties).not.toHaveProperty('executeImmediately');
  });

  it('accepts an optional projectId on every project tool and none on app-level tools', async () => {
    await connectClientToServer();
    const result = await client!.listTools();
    const projectIdDescription =
      'NeoSQL project ID from list-projects or create-project. NeoSQL Desktop opens the project if needed. Omit it to use the project configured with --project-id, or the project currently open in NeoSQL Desktop.';

    for (const toolName of [
      'list-connections',
      'list-tables',
      'get-table-details',
      'get-data-standards',
      'standardize-names',
      'search-dictionary',
      'erd-create-tables',
      'erd-modify-tables',
      'execute-query',
      'generate-code',
    ]) {
      const schema = inputSchemaFor(result.tools, toolName);
      expect(propertySchema(schema, 'projectId').description, toolName).toBe(projectIdDescription);
      expect(requiredFields(schema), toolName).not.toContain('projectId');
    }
    for (const toolName of ['list-projects', 'create-project']) {
      expect(inputSchemaFor(result.tools, toolName).properties ?? {}, toolName).not.toHaveProperty(
        'projectId',
      );
    }
  });

  it('requires name and dataSource for create-project', async () => {
    await connectClientToServer();
    const result = await client!.listTools();

    expect(requiredFields(inputSchemaFor(result.tools, 'create-project')).sort()).toEqual([
      'dataSource',
      'name',
    ]);
  });

  it('rejects partial coordinate tuples for every database tool', async () => {
    await connectClientToServer();
    const cases = [
      { name: 'list-tables', arguments: { connectionId: '57' } },
      {
        name: 'get-table-details',
        arguments: { tableNames: ['users'], connectionId: '57' },
      },
      { name: 'get-data-standards', arguments: { connectionId: '57' } },
      {
        name: 'standardize-names',
        arguments: { kind: 'TABLE', names: ['customer'], connectionId: '57' },
      },
      { name: 'search-dictionary', arguments: { queries: ['customer'], connectionId: '57' } },
      { name: 'erd-create-tables', arguments: { tableDefinitions: [], connectionId: '57' } },
      { name: 'erd-modify-tables', arguments: { alterations: [], connectionId: '57' } },
      { name: 'execute-query', arguments: { sql: 'SELECT 1', connectionId: '57' } },
    ];

    for (const testCase of cases) {
      const result = await client!.callTool(testCase);
      const content = result.content as Array<{ type: string; text?: string }>;
      expect(result.isError, testCase.name).toBe(true);
      expect(content[0]?.text, testCase.name).toContain('-32602');
      expect(content[0]?.text, testCase.name).toContain(
        'connectionId, database, and schema must be provided together or all omitted.',
      );
    }
  });
});

interface JsonSchema {
  additionalProperties?: boolean;
  description?: string;
  anyOf?: JsonSchema[];
  items?: JsonSchema;
  minItems?: number;
  minLength?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  type?: string | string[];
}

const inputSchemaFor = (
  tools: Array<{ name: string; inputSchema: unknown }>,
  toolName: string,
): JsonSchema => {
  const tool = tools.find((t) => t.name === toolName);
  expect(tool, toolName).toBeDefined();
  return tool!.inputSchema as JsonSchema;
};

const propertySchema = (schema: JsonSchema, propertyName: string): JsonSchema => {
  const property = schema.properties?.[propertyName];
  expect(property, propertyName).toBeDefined();
  return property!;
};

const arrayItemSchema = (schema: JsonSchema): JsonSchema => {
  expect(schema.type).toBe('array');
  expect(schema.items).toBeDefined();
  return schema.items!;
};

const nonNullSchema = (schema: JsonSchema): JsonSchema =>
  schema.anyOf?.find((candidate) => candidate.type !== 'null') ?? schema;

const allowsNull = (schema: JsonSchema): boolean =>
  schema.type === 'null' ||
  (Array.isArray(schema.type) && schema.type.includes('null')) ||
  !!schema.anyOf?.some((candidate) => allowsNull(candidate));

const requiredFields = (schema: JsonSchema): string[] => schema.required ?? [];
