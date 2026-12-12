import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  callUpstreamTool,
  normalizeOptionalNullableString,
  type UpstreamToolDeps,
} from '../shared.js';
import { coordinateInputShape, validateCoordinateInput } from '../context/coordinates.js';
import { projectTargetInputShape, splitProjectTarget } from '../context/project-target.js';
import {
  DATA_STANDARDS_TIMEOUT_MS,
  DEFAULT_SEARCH_LIMIT,
  MAX_QUERIES,
  MAX_SEARCH_LIMIT,
  requireDataStandardsApp,
  standardsTextSchema,
} from './shared.js';

export type SearchDictionaryDeps = UpstreamToolDeps;

export const registerSearchDictionaryTool = (
  server: McpServer,
  deps: SearchDictionaryDeps,
): void => {
  const title = 'Search Dictionary';
  server.registerTool(
    'search-dictionary',
    {
      title,
      annotations: {
        title,
        readOnlyHint: true,
        openWorldHint: false,
      },
      description:
        'Search the standard word dictionary and the standard domain pack of the connection. Use it when ' +
        'standardize-names left part of a name unmatched, to find the standard word for a concept ' +
        '(by name, abbreviation, synonym, forbidden word, related word or description), or to find a ' +
        'domain (by name, category, type or description). ' +
        'Returns one result per query, in the order given: words (name, abbreviation, what matched, its ' +
        'domain, synonyms, forbidden words, related words, antonyms, description) and domains (name, ' +
        'type on this DBMS, nullability, default, enum values). Exact matches come first, then prefix ' +
        'matches, then partial ones; case, spaces and underscores are ignored. wordsTruncated / ' +
        'domainsTruncated tell that more matched than limit. ' +
        'Searches only what is saved in NeoSQL and changes nothing. Needs NeoSQL Desktop newer than 4.6.0. ' +
        'Provide connectionId, database, and schema together, or omit all three to use the active project Default. ' +
        'Optionally pass projectId (from list-projects or create-project) to target a project; NeoSQL Desktop opens it if needed.',
      inputSchema: {
        queries: z
          .array(standardsTextSchema)
          .min(1)
          .max(MAX_QUERIES)
          .describe(
            `Search terms (1 to ${MAX_QUERIES}), each searched on its own, e.g. ["customer", "amount"]. ` +
              'Search single concepts, not whole names.',
          ),
        scope: z
          .enum(['WORDS', 'DOMAINS', 'ALL'])
          .optional()
          .describe('What to search: WORDS, DOMAINS, or ALL (default).'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_SEARCH_LIMIT)
          .optional()
          .describe(
            `Most words and most domains returned per query (1 to ${MAX_SEARCH_LIMIT}, default ${DEFAULT_SEARCH_LIMIT}).`,
          ),
        ...coordinateInputShape,
        ...projectTargetInputShape,
      },
    },
    async (args, request) => {
      validateCoordinateInput(args);
      const { projectId, input } = splitProjectTarget(args);
      const database = normalizeOptionalNullableString(input.database);
      return callUpstreamTool(
        deps,
        'search-dictionary',
        { ...input, ...(database === undefined ? {} : { database }) },
        {
          ...(projectId === undefined ? {} : { projectId }),
          request,
          timeoutMs: DATA_STANDARDS_TIMEOUT_MS,
          ...requireDataStandardsApp('search-dictionary'),
        },
      );
    },
  );
};
