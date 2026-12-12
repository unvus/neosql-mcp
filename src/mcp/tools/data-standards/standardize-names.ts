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
  MAX_NAMES,
  requireDataStandardsApp,
  standardsTextSchema,
} from './shared.js';

export type StandardizeNamesDeps = UpstreamToolDeps;

export const registerStandardizeNamesTool = (
  server: McpServer,
  deps: StandardizeNamesDeps,
): void => {
  const title = 'Standardize Names';
  server.registerTool(
    'standardize-names',
    {
      title,
      annotations: {
        title,
        readOnlyHint: true,
        openWorldHint: false,
      },
      description:
        'Convert logical (business) names into standard physical names with the standard word dictionary ' +
        'of the connection: the same conversion NeoSQL applies when a person types a logical name. ' +
        'Returns one result per name, in the order given: physicalName (in the letter case this DBMS ' +
        'stores; null when no word matched), complete (false when part of the name is not in the ' +
        'dictionary; the parts are in unmatched), standardLogicalName (only when a synonym or forbidden ' +
        'word was replaced by its standard word), words (how each part was read), forbidden (terms that ' +
        'must not be used and the word to use instead) and, for columns, suggestedDomains (best first). ' +
        'Use physicalName as the table or column name and pass the name you converted as logicalName; ' +
        'prefer a suggested domain as domain. When complete is false, look for a fitting word with ' +
        'search-dictionary or ask the user; do not silently invent an abbreviation. ' +
        'Without a dictionary every physicalName is null. Changes nothing. ' +
        'Needs NeoSQL Desktop newer than 4.6.0. ' +
        'Provide connectionId, database, and schema together, or omit all three to use the active project Default. ' +
        'Optionally pass projectId (from list-projects or create-project) to target a project; NeoSQL Desktop opens it if needed.',
      inputSchema: {
        kind: z
          .enum(['TABLE', 'COLUMN'])
          .describe(
            'What the names are for. It decides the letter case and, for COLUMN, adds suggestedDomains.',
          ),
        names: z
          .array(standardsTextSchema)
          .min(1)
          .max(MAX_NAMES)
          .describe(
            `Logical names to convert (1 to ${MAX_NAMES}), e.g. ["customer number", "order date"]. ` +
              'Convert all names of a table in one call.',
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
        'standardize-names',
        { ...input, ...(database === undefined ? {} : { database }) },
        {
          ...(projectId === undefined ? {} : { projectId }),
          request,
          timeoutMs: DATA_STANDARDS_TIMEOUT_MS,
          ...requireDataStandardsApp('standardize-names'),
        },
      );
    },
  );
};
