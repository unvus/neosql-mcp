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
  alterTableDefSchema,
  usesDataStandardsInAlteration,
  usesVirtualRelationInput,
} from './input-models.js';
import { requireAppFeatures, type AppFeature } from '../app-capabilities.js';

export type ErdModifyTablesDeps = UpstreamToolDeps;

export const registerErdModifyTablesTool = (server: McpServer, deps: ErdModifyTablesDeps): void => {
  const title = 'ERD Modify Tables';
  server.registerTool(
    'erd-modify-tables',
    {
      title,
      annotations: {
        title,
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
      description:
        'Modify virtual table models in a NeoSQL ERD without executing SQL or changing the database. ' +
        'Alterations may rename tables, update comments and primary keys, and add, modify, or remove ' +
        'columns, indexes, foreign keys, and UNIQUE / CHECK / EXCLUSION constraints. ' +
        'For table comments, use remarksOperation.modify=true when an empty string is intentional. ' +
        'foreignKeyOperations with virtual=true add or drop NeoSQL virtual relations: relations stored only ' +
        'in NeoSQL that never produce DDL, for an FK the database intentionally does not enforce or a ' +
        'code/category mapping with fixed values. Never turn a virtual relation into foreign key DDL. ' +
        'Problems are reported per table in warnings; added and dropped virtual relation names are ' +
        'returned in virtualRelations. Virtual relations need NeoSQL Desktop newer than 4.3.0; with an older ' +
        'app the whole request is refused before anything is sent. ' +
        'logicalName (table, column) sets the business name kept only in NeoSQL, and domain binds a column ' +
        'to a standard domain from get-data-standards, which then gives its type; both need NeoSQL Desktop ' +
        'newer than 4.6.0 and are refused the same way on an older app. ' +
        'Provide connectionId, database, and schema together, or omit all three to use the active project Default. ' +
        'Optionally pass projectId (from list-projects or create-project) to target a project; NeoSQL Desktop opens it if needed.',
      inputSchema: {
        alterations: z
          .array(alterTableDefSchema)
          .describe('Virtual table alterations to apply to the ERD model.'),
        ...coordinateInputShape,
        ...projectTargetInputShape,
      },
    },
    async (args, request) => {
      validateCoordinateInput(args);
      const { projectId, input } = splitProjectTarget(args);
      const database = normalizeOptionalNullableString(input.database);
      // An older app would turn virtual relation operations into real foreign keys, and drop
      // logicalName / domain while reporting success: send the request only after the app
      // reports each capability it needs. Other requests skip the check.
      const needed: AppFeature[] = [];
      if (
        input.alterations.some((alteration) =>
          alteration.foreignKeyOperations.some(usesVirtualRelationInput),
        )
      )
        needed.push('virtualRelations');
      if (input.alterations.some(usesDataStandardsInAlteration)) needed.push('dataStandards');
      return callUpstreamTool(
        deps,
        'erd-modify-tables',
        { ...input, ...(database === undefined ? {} : { database }) },
        {
          ...(projectId === undefined ? {} : { projectId }),
          request,
          timeoutMs: 60_000,
          ...requireAppFeatures(deps.postRpc, needed, 'erd-modify-tables', 60_000),
        },
      );
    },
  );
};
