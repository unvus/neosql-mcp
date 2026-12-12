import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../../../../src/mcp/server.js';

describe('get-context-help tool', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('explains active project Default and optional coordinate discovery', async () => {
    const server = createServer();
    const [st, ct] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(ct);
    cleanups.push(() => client.close());

    const result = await client.callTool({
      name: 'get-context-help',
      arguments: {},
    });

    expect(result.isError).not.toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    const data = JSON.parse(content[0]?.text ?? '{}') as Record<string, unknown>;
    expect(data).toEqual({
      description: 'NeoSQL active project context guide',
      activeProject: {
        source: 'NeoSQL Desktop',
        description:
          'Tools use the projectId passed to the tool, else the project configured with --project-id, else the project currently open in NeoSQL Desktop. NeoSQL Desktop opens a target project when needed and runs the tool after it is fully loaded.',
      },
      projectSelection: {
        tools: ['list-projects', 'create-project'],
        description:
          'When no project is open or configured, call list-projects and pass the chosen projectId to other tools. To start a new design, call create-project (a local project with one designOnly connection as the Default) and pass the returned projectId. With --project-id, tools accept only that project.',
      },
      defaultContext: {
        location: 'NeoSQL project MCP Access Control',
        description:
          'Omit connectionId, database, and schema together to use the active project Default.',
      },
      explicitContext: {
        fields: ['connectionId', 'database', 'schema'],
        rule: 'Provide all three fields together or omit all three.',
        description:
          'Copy one MCP-enabled tuple from list-connections. Use database: null for DBMSs without a database hierarchy.',
      },
      discovery: {
        tool: 'list-connections',
        description:
          'Use list-connections when no Default is configured or when you need a different enabled coordinate.',
      },
      dataStandards: {
        tools: ['get-data-standards', 'standardize-names', 'search-dictionary'],
        description:
          'Before designing tables, call get-data-standards for the target connection. When a dictionary is assigned, convert logical (business) names with standardize-names and use the returned physicalName; look up words and domains with search-dictionary. When a domain pack is assigned, pass a domain name as domain in erd-create-tables / erd-modify-tables instead of choosing a type, and pass the business name as logicalName. Read the warnings in the result. These need NeoSQL Desktop newer than 4.6.0.',
      },
      clientConfig: {
        example: {
          mcpServers: {
            neosql: {
              command: 'npx',
              args: ['-y', 'neosql-mcp'],
            },
          },
        },
        description: 'The same identifier-free client configuration works for every project.',
      },
    });
  });
});
