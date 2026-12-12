import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  callUpstreamTool,
  normalizeOptionalNullableString,
  type UpstreamToolDeps,
} from '../shared.js';
import { coordinateInputShape, validateCoordinateInput } from '../context/coordinates.js';
import { projectTargetInputShape, splitProjectTarget } from '../context/project-target.js';
import { tableDefSchema, usesDataStandardsInCreate } from './input-models.js';
import { requireAppFeatures } from '../app-capabilities.js';

export type ErdCreateTablesDeps = UpstreamToolDeps;

export const registerErdCreateTablesTool = (server: McpServer, deps: ErdCreateTablesDeps): void => {
  const title = 'ERD Create Tables';
  server.registerTool(
    'erd-create-tables',
    {
      title,
      annotations: {
        title,
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      description:
        'Create one or more virtual tables in a NeoSQL ERD without executing SQL or changing the database. ' +
        'Each definition may include columns, primary keys, foreign keys, indexes, and table-level ' +
        'constraints (UNIQUE / CHECK / EXCLUSION). To add NeoSQL virtual relations (no DDL), create the ' +
        'tables first and then call erd-modify-tables with virtual=true. ' +
        'Tables that fail validation or conflict with an ' +
        'existing model are skipped and reported; successful tables remain pending ERD changes. ' +
        'Works on designOnly connections (no database connection info), so it can draft an initial schema ' +
        'before any database exists. ' +
        'Call get-data-standards first: when the connection has a dictionary or a domain pack, name tables ' +
        'and columns with standardize-names, pass the business name as logicalName, and pass a domain name ' +
        'as domain instead of choosing a type. A created table may carry warnings (a type replaced by its ' +
        'domain, a name that differs from the dictionary): read them and fix or report them. logicalName ' +
        'and domain need NeoSQL Desktop newer than 4.6.0; with an older app the whole request is refused ' +
        'before anything is sent. ' +
        'Provide connectionId, database, and schema together, or omit all three to use the active project Default. ' +
        'Optionally pass projectId (from list-projects or create-project) to target a project; NeoSQL Desktop opens it if needed.',
      inputSchema: {
        tableDefinitions: z
          .array(tableDefSchema)
          .describe('Virtual table definitions to add to the ERD.'),
        ...coordinateInputShape,
        ...projectTargetInputShape,
      },
    },
    async (args, request) => {
      validateCoordinateInput(args);
      const { projectId, input } = splitProjectTarget(args);
      const database = normalizeOptionalNullableString(input.database);
      // An older app would drop logicalName and domain and still report success: send the
      // request only after the app reports the capability. Other requests skip the check.
      const needsDataStandards = input.tableDefinitions.some(usesDataStandardsInCreate);
      return callUpstreamTool(
        deps,
        'erd-create-tables',
        { ...input, ...(database === undefined ? {} : { database }) },
        {
          ...(projectId === undefined ? {} : { projectId }),
          request,
          timeoutMs: 60_000,
          ...requireAppFeatures(
            deps.postRpc,
            needsDataStandards ? ['dataStandards'] : [],
            'erd-create-tables',
            60_000,
          ),
        },
      );
    },
  );
};
