import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../../../../src/mcp/server.js';
import {
  startMockRpcServer,
  type MockRpcRequest,
  type MockRpcResponse,
} from '../../../helpers/mock-uds-server.js';
import { makeTestSocketPath, removeSocketFile } from '../../../helpers/socket.js';

describe('data standards tools', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup) await cleanup();
    }
  });

  const coordinates = { connectionId: '57', database: 'sales', schema: 'public' };
  const payload = (result: Awaited<ReturnType<Client['callTool']>>) =>
    JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>;

  it('get-data-standards forwards the coordinates and returns what NeoSQL answered', async () => {
    const standards = {
      dictionary: { name: 'Standard words', wordCount: 2, matchType: 'COMBINATION' },
      domainPack: { name: 'Standard domains', domainCount: 1 },
      domains: [{ name: 'NO_V20', type: 'VARCHAR(20)', nullable: false }],
      domainsTruncated: false,
    };
    const { client, received } = await setupClient(() => ({ kind: 'result', result: standards }));

    const result = await client.callTool({ name: 'get-data-standards', arguments: coordinates });

    expect(result.isError).not.toBe(true);
    expect(payload(result)).toEqual(standards);
    expect(received.map((request) => request.method)).toEqual(['get-data-standards']);
    expect(received[0]?.params).toEqual({ sessionId: expect.any(String), input: coordinates });
  });

  it('get-data-standards uses the active project Default when no coordinates are given', async () => {
    const { client, received } = await setupClient();

    const result = await client.callTool({ name: 'get-data-standards', arguments: {} });

    expect(result.isError).not.toBe(true);
    expect(received[0]?.params).toEqual({ sessionId: expect.any(String), input: {} });
  });

  it('standardize-names forwards kind and names in the order given', async () => {
    const { client, received } = await setupClient();

    const result = await client.callTool({
      name: 'standardize-names',
      arguments: { kind: 'COLUMN', names: ['customer number', 'order date'], ...coordinates },
    });

    expect(result.isError).not.toBe(true);
    expect(received.map((request) => request.method)).toEqual(['standardize-names']);
    expect(received[0]?.params).toEqual({
      sessionId: expect.any(String),
      input: { kind: 'COLUMN', names: ['customer number', 'order date'], ...coordinates },
    });
  });

  it('search-dictionary forwards queries and leaves scope and limit to NeoSQL when omitted', async () => {
    const { client, received } = await setupClient();

    await client.callTool({ name: 'search-dictionary', arguments: { queries: ['customer'] } });
    await client.callTool({
      name: 'search-dictionary',
      arguments: { queries: ['amount'], scope: 'DOMAINS', limit: 5 },
    });

    expect(received[0]?.params).toEqual({
      sessionId: expect.any(String),
      input: { queries: ['customer'] },
    });
    expect(received[1]?.params).toEqual({
      sessionId: expect.any(String),
      input: { queries: ['amount'], scope: 'DOMAINS', limit: 5 },
    });
  });

  it.each([
    ['standardize-names without names', 'standardize-names', { kind: 'TABLE', names: [] }],
    [
      'standardize-names with more than 100 names',
      'standardize-names',
      { kind: 'TABLE', names: Array.from({ length: 101 }, (_, index) => `name ${index}`) },
    ],
    ['standardize-names with a blank name', 'standardize-names', { kind: 'TABLE', names: [' '] }],
    [
      'standardize-names with a name over 200 characters',
      'standardize-names',
      { kind: 'TABLE', names: ['a'.repeat(201)] },
    ],
    ['standardize-names with an unknown kind', 'standardize-names', { kind: 'VIEW', names: ['a'] }],
    ['search-dictionary without queries', 'search-dictionary', { queries: [] }],
    [
      'search-dictionary with more than 20 queries',
      'search-dictionary',
      { queries: Array.from({ length: 21 }, (_, index) => `q${index}`) },
    ],
    ['search-dictionary with limit 0', 'search-dictionary', { queries: ['a'], limit: 0 }],
    ['search-dictionary with limit 21', 'search-dictionary', { queries: ['a'], limit: 21 }],
    [
      'search-dictionary with an unknown scope',
      'search-dictionary',
      { queries: ['a'], scope: 'TABLES' },
    ],
  ])('rejects %s before calling NeoSQL', async (_, name, args) => {
    const { client, received } = await setupClient();

    const result = await client.callTool({ name, arguments: args });

    expect(result.isError).toBe(true);
    expect(received).toHaveLength(0);
  });

  it('accepts a 200-character name that uses characters outside the BMP', async () => {
    const { client, received } = await setupClient();

    const result = await client.callTool({
      name: 'standardize-names',
      // 200 code points, 400 UTF-16 units
      arguments: { kind: 'TABLE', names: ['𠀀'.repeat(200)] },
    });

    expect(result.isError).not.toBe(true);
    expect(received).toHaveLength(1);
  });

  it.each([
    ['get-data-standards', {}],
    ['standardize-names', { kind: 'TABLE', names: ['customer'] }],
    ['search-dictionary', { queries: ['customer'] }],
  ])(
    '%s tells the caller to update NeoSQL Desktop when the app does not know the method',
    async (name, args) => {
      const { client, received } = await setupClient(() => ({
        kind: 'rpc-error',
        code: -32601,
        message: `method-not-found: ${name}`,
        rpcKind: 'method-not-found',
      }));

      const result = await client.callTool({ name, arguments: args });

      expect(result.isError).toBe(true);
      expect(payload(result)).toMatchObject({ status: 'app_update_required', method: name });
      expect(payload(result).message).toContain('newer than 4.6.0');
      // Sent once; an unknown method changes nothing, so there is no retry.
      expect(received.map((request) => request.method)).toEqual([name]);
    },
  );

  it('keeps other NeoSQL errors as they are', async () => {
    const { client } = await setupClient(() => ({
      kind: 'rpc-error',
      code: -32000,
      message: 'MCP access is not enabled',
      rpcKind: 'forbidden',
    }));

    const result = await client.callTool({ name: 'get-data-standards', arguments: {} });

    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0]!.text).toContain(
      'MCP access is not enabled',
    );
  });

  async function setupClient(
    respond: (request: MockRpcRequest) => MockRpcResponse = () => ({
      kind: 'result',
      result: { ok: true },
    }),
  ): Promise<{ client: Client; received: MockRpcRequest[] }> {
    const socketPath = makeTestSocketPath();
    const received: MockRpcRequest[] = [];
    const mock = await startMockRpcServer({
      socketPath,
      runtimeStatus: {
        app: 'neosql',
        profile: 'prod',
        renderer: 'responsive',
        project: { state: 'ready', projectId: 'A' },
      },
      handler: (request) => {
        received.push(request);
        return respond(request);
      },
    });
    cleanups.push(async () => {
      await mock.close();
      removeSocketFile(socketPath);
    });

    const server = createServer({ socketPath });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(clientTransport);
    cleanups.push(() => client.close());
    return { client, received };
  }
});
