import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  callUpstreamTool,
  normalizeOptionalNullableString,
  type UpstreamToolDeps,
} from '../shared.js';
import { coordinateInputShape, validateCoordinateInput } from '../context/coordinates.js';
import { projectTargetInputShape, splitProjectTarget } from '../context/project-target.js';
import { DATA_STANDARDS_TIMEOUT_MS, requireDataStandardsApp } from './shared.js';

export type GetDataStandardsDeps = UpstreamToolDeps;

export const registerGetDataStandardsTool = (
  server: McpServer,
  deps: GetDataStandardsDeps,
): void => {
  const title = 'Get Data Standards';
  server.registerTool(
    'get-data-standards',
    {
      title,
      annotations: {
        title,
        readOnlyHint: true,
        openWorldHint: false,
      },
      description:
        'Get the data standards the user assigned to a connection in NeoSQL: the standard word dictionary ' +
        '(name, word count, how names are matched) and the standard domain pack with its domains (name, the ' +
        'column type on this DBMS, nullability, default, enum values, category). ' +
        'Call it before designing or changing tables. When dictionary is not null, do not invent physical ' +
        'names: convert the business names with standardize-names. When domainPack is not null, do not ' +
        'choose column types freely: pass a domain name as domain to erd-create-tables / erd-modify-tables. ' +
        'dictionary and domainPack are null when none is assigned; then name and type as usual. ' +
        'domainsTruncated=true means the list was cut: find the rest with search-dictionary. ' +
        'Reads only what is saved in NeoSQL; it changes nothing and does not query the database, so it ' +
        'works on designOnly connections. Assigning a dictionary or domain pack is done by the user in ' +
        'NeoSQL, not by a tool. Needs NeoSQL Desktop newer than 4.6.0. ' +
        'Provide connectionId, database, and schema together, or omit all three to use the active project Default. ' +
        'Optionally pass projectId (from list-projects or create-project) to target a project; NeoSQL Desktop opens it if needed.',
      inputSchema: {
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
        'get-data-standards',
        { ...input, ...(database === undefined ? {} : { database }) },
        {
          ...(projectId === undefined ? {} : { projectId }),
          request,
          timeoutMs: DATA_STANDARDS_TIMEOUT_MS,
          ...requireDataStandardsApp('get-data-standards'),
        },
      );
    },
  );
};
