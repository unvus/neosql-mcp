import { z } from 'zod';
import { HttpClientError } from '../../upstream/http-client.js';
import { jsonToolErrorResult, type PostRpc, type ToolTextResult } from './shared.js';

/**
 * Feature ids that NeoSQL Desktop reports from the internal `get-capabilities` RPC.
 * An id exists only for input an older app would silently handle differently; a new RPC
 * method needs none because an older app rejects it with method-not-found.
 *
 * - virtualRelations: erd-modify-tables foreignKeyOperations with virtual / identifying /
 *   conditions / pkSchemaName. An older app ignores those fields and treats the operation as
 *   a real foreign key, so such a request must never reach it.
 * - dataStandards: logicalName / domain on tables and columns of erd-create-tables and
 *   erd-modify-tables. An older app drops both fields and reports success, leaving columns
 *   without the standard domain the caller asked for.
 */
export type AppFeature = 'virtualRelations' | 'dataStandards';

/** What to tell the caller about an app that lacks the feature. */
const featureRequirements: Record<
  AppFeature,
  { name: string; appVersion: string; noFallback: string }
> = {
  virtualRelations: {
    name: 'Virtual relations',
    appVersion: 'newer than 4.3.0',
    noFallback: 'Do not send them as regular foreign keys instead.',
  },
  dataStandards: {
    name: 'Logical names and standard domains',
    appVersion: 'newer than 4.6.0',
    noFallback:
      'Do not resend the request without logicalName and domain unless the user accepts tables ' +
      'that carry neither.',
  },
};

const capabilitiesSchema = z
  .object({ appVersion: z.string(), features: z.array(z.string()) })
  .passthrough();

export type AppFeatureSupport =
  | { status: 'supported' }
  | { status: 'unsupported'; appVersion?: string }
  | { status: 'unknown' };

/**
 * Ask the running app once. Never cached: there is no persistent upstream connection whose
 * reconnect could invalidate a cache, and the user may update or downgrade NeoSQL Desktop
 * between two calls. A stale "supported" would send virtual relations to an old app.
 */
export const checkAppFeature = async (
  postRpc: PostRpc,
  feature: AppFeature,
): Promise<AppFeatureSupport> => supportOf(await readAppCapabilities(postRpc), feature);

type AppCapabilities =
  | { status: 'reported'; appVersion: string; features: string[] }
  /** An app from before get-capabilities: it has none of the features. */
  | { status: 'old-app' }
  | { status: 'unknown' };

const readAppCapabilities = async (postRpc: PostRpc): Promise<AppCapabilities> => {
  let response: unknown;
  try {
    response = await postRpc('get-capabilities', {}, { timeoutMs: 1000 });
  } catch (error) {
    return isMethodNotFound(error) ? { status: 'old-app' } : { status: 'unknown' };
  }
  const parsed = capabilitiesSchema.safeParse(response);
  if (!parsed.success) return { status: 'unknown' };
  return {
    status: 'reported',
    appVersion: parsed.data.appVersion,
    features: parsed.data.features,
  };
};

const supportOf = (capabilities: AppCapabilities, feature: AppFeature): AppFeatureSupport => {
  if (capabilities.status === 'unknown') return { status: 'unknown' };
  if (capabilities.status === 'old-app') return { status: 'unsupported' };
  return capabilities.features.includes(feature)
    ? { status: 'supported' }
    : { status: 'unsupported', appVersion: capabilities.appVersion };
};

/** What an Electron main answers for an RPC method it does not know. */
const isMethodNotFound = (error: unknown): boolean =>
  error instanceof HttpClientError &&
  error.kind === 'rpc-error' &&
  (error.rpcKind === 'method-not-found' || error.rpcCode === -32601);

class AppFeatureUnavailableError extends Error {
  constructor(readonly result: ToolTextResult) {
    super('NeoSQL Desktop does not support a feature this request needs.');
  }
}

/**
 * callUpstreamTool options that send the operation only when the app reports every one of
 * `features`. The app is asked once, after Desktop preparation; when a feature is missing,
 * nothing of the operation is sent and the first missing feature is reported.
 * With no features there is no check and the options are empty.
 */
export const requireAppFeatures = (
  postRpc: PostRpc,
  features: readonly AppFeature[],
  method: string,
  operationTimeoutMs: number,
): {
  prepareRpc?: () => Promise<{ timeoutMs: number }>;
  mapOperationErrorResult?: (error: unknown) => ToolTextResult | undefined;
} => {
  if (features.length === 0) return {};
  return {
    prepareRpc: async () => {
      const capabilities = await readAppCapabilities(postRpc);
      for (const feature of features) {
        const support = supportOf(capabilities, feature);
        if (support.status !== 'supported')
          throw new AppFeatureUnavailableError(featureUnavailableResult(feature, method, support));
      }
      return { timeoutMs: operationTimeoutMs };
    },
    mapOperationErrorResult: (error) =>
      error instanceof AppFeatureUnavailableError ? error.result : undefined,
  };
};

/**
 * callUpstreamTool options for a tool whose RPC method an older app does not have. The app
 * rejects the unknown method without doing anything, so the request is simply sent and that
 * rejection is turned into an update notice.
 */
export const requireAppMethod = (
  method: string,
  appVersion: string,
  withoutIt: string,
): { mapOperationErrorResult: (error: unknown) => ToolTextResult | undefined } => ({
  mapOperationErrorResult: (error) =>
    isMethodNotFound(error)
      ? jsonToolErrorResult({
          status: 'app_update_required',
          method,
          message:
            `${method} needs NeoSQL Desktop ${appVersion}. This NeoSQL Desktop does not have it, ` +
            'so nothing was read or changed.',
          nextAction: `Ask the user to update NeoSQL Desktop to the latest version, then request again. ${withoutIt}`,
        })
      : undefined,
});

const featureUnavailableResult = (
  feature: AppFeature,
  method: string,
  support: Exclude<AppFeatureSupport, { status: 'supported' }>,
): ToolTextResult => {
  const { name, appVersion, noFallback } = featureRequirements[feature];
  if (support.status === 'unknown') {
    return jsonToolErrorResult({
      status: 'capability_check_failed',
      feature,
      requestSent: false,
      message:
        `Could not confirm that NeoSQL Desktop supports ${name.toLowerCase()}, so ${method} was not sent. ` +
        'Nothing in this request was created or changed.',
      nextAction:
        'Run the tool again. If this keeps happening, ask the user to restart or update NeoSQL Desktop. ' +
        noFallback,
    });
  }
  return jsonToolErrorResult({
    status: 'app_update_required',
    feature,
    ...(support.appVersion === undefined ? {} : { appVersion: support.appVersion }),
    requestSent: false,
    message:
      `${name} need NeoSQL Desktop ${appVersion}. This NeoSQL Desktop does not support them, so ${method} ` +
      'was not sent. Nothing in this request was created or changed.',
    nextAction: `Ask the user to update NeoSQL Desktop to the latest version, then request again. ${noFallback}`,
  });
};
