import { randomUUID } from 'node:crypto';
import { toolErrorResult } from '../error-map.js';
import { HttpClientError } from '../../upstream/http-client.js';
import type { ProgressNotification } from '@modelcontextprotocol/sdk/types.js';
import { preparationPayload, progressMessages } from './preparation-messages.js';
import type { DesktopReadyResult, PreparationContext } from '../../upstream/desktop-readiness.js';
import { logger } from '../../infra/logger.js';
import { resolveProjectTarget } from './context/project-target.js';

export interface ToolTextResult {
  [key: string]: unknown;
  isError?: true;
  content: Array<{ type: 'text'; text: string }>;
}

export type PostRpc = <T = unknown>(
  method: string,
  params?: unknown,
  opts?: { timeoutMs?: number; signal?: AbortSignal },
) => Promise<T>;

export type JsonStringifier = (payload: unknown) => string;
export type ErrorResultMapper = (err: unknown) => ToolTextResult | undefined;
export type DesktopFocusRequester = () => Promise<void>;

export interface UpstreamToolDeps {
  projectId?: string;
  postRpc: PostRpc;
  sessionId: string;
  ensureDesktopReady?: (context?: PreparationContext) => Promise<DesktopReadyResult>;
  requestDesktopFocus?: DesktopFocusRequester;
}

export interface ToolRequestContext {
  signal: AbortSignal;
  _meta?: { progressToken?: string | number | undefined };
  sendNotification: (notification: ProgressNotification) => Promise<void>;
}

export interface UpstreamToolParams<TInput> {
  context?: { expectedProjectId: string };
  sessionId: string;
  input: TInput;
}

export const jsonTextResult = (
  payload: unknown,
  stringify: JsonStringifier = JSON.stringify,
): ToolTextResult => ({
  content: [{ type: 'text', text: stringify(payload) }],
});

export const callUpstreamTool = async <TResult = unknown, TInput = unknown>(
  deps: UpstreamToolDeps,
  method: string,
  input: TInput,
  opts: {
    request?: ToolRequestContext;
    timeoutMs?: number;
    stringifyResult?: JsonStringifier;
    mapErrorResult?: ErrorResultMapper;
    /** Run after Desktop preparation, before the single operation request. */
    prepareRpc?: () => Promise<{ timeoutMs: number; params?: Record<string, unknown> }>;
    mapResult?: (result: TResult) => ToolTextResult;
    /** Opt-in override for operation-specific errors, before lifecycle defaults. */
    mapOperationErrorResult?: ErrorResultMapper;
    /**
     * 'project' (default): the target project must be open and ready.
     * 'app': only NeoSQL Desktop must be ready; no project target or navigation.
     */
    preparation?: 'project' | 'app';
    /** Forward cancellation only when the upstream operation supports it. */
    cancelOperation?: boolean;
    /**
     * Progress message sent right before the operation, for operations that wait for the user in
     * NeoSQL Desktop (a confirmation dialog). Sent only when the client asked for progress.
     */
    waitingMessage?: string;
    /** Per-call target from the tool input, resolved against --project-id. */
    projectId?: string;
  } = {},
): Promise<ToolTextResult> => {
  const request = opts.request;
  request?.signal.throwIfAborted();
  const appOnly = opts.preparation === 'app';
  let targetProjectId: string | undefined;
  if (!appOnly) {
    const target = resolveProjectTarget(deps.projectId, opts.projectId);
    if (!target.ok) return jsonToolErrorResult(target.payload);
    targetProjectId = target.projectId;
  }
  const readyState = appOnly ? 'app_ready' : 'ready';
  const diagnostic = { component: 'McpProgress', traceId: randomUUID(), method, pid: process.pid };
  const startedAt = performance.now();
  const progressToken = request?._meta?.progressToken;
  logger.debug(
    {
      ...diagnostic,
      event: 'preparation_started',
      progressTokenPresent: progressToken !== undefined,
      progressTokenType: typeof progressToken,
    },
    'Preparation diagnostics',
  );
  let progress = 0;
  let preparationDeadline: number | undefined;
  if (deps.ensureDesktopReady !== undefined) {
    // Preparation has its own terminal results; operation errors below keep their existing mapping.
    const desktopReady = await deps.ensureDesktopReady({
      ...(request ? { signal: request.signal } : {}),
      ...(appOnly ? { appOnly: true } : {}),
      ...(targetProjectId === undefined ? {} : { projectId: targetProjectId }),
      onState: async (state) => {
        request?.signal.throwIfAborted();
        if (progressToken === undefined) {
          logger.debug(
            { ...diagnostic, event: 'progress_skipped', state, reason: 'missing_progress_token' },
            'Preparation diagnostics',
          );
          return;
        }
        const notification: ProgressNotification = {
          method: 'notifications/progress',
          params: { progressToken, progress: ++progress, message: progressMessages[state] },
        };
        const fields = { ...diagnostic, state, progress, message: progressMessages[state] };
        logger.debug({ ...fields, event: 'progress_send_started' }, 'Preparation diagnostics');
        try {
          await request!.sendNotification(notification);
          logger.debug({ ...fields, event: 'progress_send_completed' }, 'Preparation diagnostics');
        } catch (error) {
          logger.debug({ ...fields, event: 'progress_send_failed' }, 'Preparation diagnostics');
          throw error;
        }
      },
    });
    request?.signal.throwIfAborted();
    logger.debug(
      {
        ...diagnostic,
        event: 'preparation_finished',
        status: desktopReady.status,
        elapsedMs: Math.round(performance.now() - startedAt),
      },
      'Preparation diagnostics',
    );
    if (desktopReady.status !== 'ready')
      return jsonToolErrorResult(preparationPayload(desktopReady));
    preparationDeadline = desktopReady.deadline;
    if (desktopReady.deadline !== undefined && performance.now() >= desktopReady.deadline) {
      return jsonToolErrorResult(
        preparationPayload({ status: 'readiness_timeout', lastState: readyState }),
      );
    }
  }
  request?.signal.throwIfAborted();
  try {
    const prepared = await opts.prepareRpc?.();
    request?.signal.throwIfAborted();
    if (preparationDeadline !== undefined && performance.now() >= preparationDeadline)
      return jsonToolErrorResult(preparationPayload({ status: 'readiness_timeout', lastState: readyState }));
    const params: UpstreamToolParams<TInput> = {
      sessionId: deps.sessionId,
      input,
      ...prepared?.params,
      ...(targetProjectId === undefined ? {} : { context: { expectedProjectId: targetProjectId } }),
    };
    const timeoutMs = prepared?.timeoutMs ?? opts.timeoutMs;
    const signal = opts.cancelOperation ? request?.signal : undefined;
    const rpcOpts = timeoutMs === undefined && signal === undefined
      ? undefined
      : {
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          ...(signal === undefined ? {} : { signal }),
        };
    logger.debug({ ...diagnostic, event: 'operation_started' }, 'Preparation diagnostics');
    if (opts.waitingMessage !== undefined && progressToken !== undefined) {
      // Best effort: the operation must still run when the client stopped listening for progress.
      await request!
        .sendNotification({
          method: 'notifications/progress',
          params: { progressToken, progress: ++progress, message: opts.waitingMessage },
        })
        .catch(() => undefined);
    }
    const result = await deps.postRpc<TResult>(method, params, rpcOpts);
    logger.debug(
      {
        ...diagnostic,
        event: 'operation_completed',
        elapsedMs: Math.round(performance.now() - startedAt),
      },
      'Preparation diagnostics',
    );
    return opts.mapResult ? opts.mapResult(result) : jsonTextResult(result, opts.stringifyResult);
  } catch (err) {
    if (opts.cancelOperation) request?.signal.throwIfAborted();
    const operationError = opts.mapOperationErrorResult?.(err);
    if (operationError !== undefined) return operationError;
    const desktopLifecycleError = desktopLifecycleErrorResult(err, deps);
    if (desktopLifecycleError !== undefined) return desktopLifecycleError;

    const mappedError = opts.mapErrorResult?.(err);
    if (mappedError !== undefined) return mappedError;

    logger.error({ component: 'McpTool', err }, 'Upstream tool call failed');
    return toolErrorResult(err);
  }
};

export const normalizeOptionalNullableString = (
  value: string | null | undefined,
): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null || value.trim() === '') return null;
  return value;
};

export const jacksonPrettyJsonStringify = (payload: unknown): string => {
  const compact = JSON.stringify(payload);
  if (compact === undefined) return 'null';
  return formatJacksonPrettyValue(JSON.parse(compact), 0);
};

const desktopLifecycleErrorResult = (
  err: unknown,
  deps: UpstreamToolDeps,
): ToolTextResult | undefined => {
  if (!(err instanceof HttpClientError)) return undefined;

  if (err.kind === 'rpc-error' && err.rpcKind === 'project-mismatch') {
    return jsonToolErrorResult({ status: 'project_mismatch', message: err.message, requestSent: true, operationStarted: false });
  }

  if (err.kind === 'timeout') {
    return jsonToolErrorResult({
      status: 'unresponsive',
      reason: 'request_timeout',
      message:
        'NeoSQL Desktop did not respond before the request timeout. The request was sent once and was not retried.',
    });
  }

  if (
    err.kind === 'rpc-error' &&
    (err.rpcKind === 'app-not-ready' || err.rpcKind === 'unavailable')
  ) {
    return jsonToolErrorResult({
      status: 'app_not_ready',
      reason: err.rpcKind,
      message:
        'NeoSQL Desktop is running, but the renderer or project session is not ready yet. Run the tool again after the app finishes loading.',
    });
  }

  if (err.kind === 'rpc-error' && err.rpcKind === 'project-not-selected') {
    return textToolErrorResult(err.message);
  }

  if (err.kind === 'rpc-error' && err.rpcKind === 'unauthenticated') {
    requestDesktopFocusWithoutBlockingResponse(deps);
    return jsonToolErrorResult({
      status: 'unauthenticated',
      reason: err.rpcKind,
      message:
        'NeoSQL Desktop is running, but no user is signed in. Sign in to NeoSQL Desktop, then run the tool again.',
    });
  }

  if (err.kind === 'rpc-error' && err.rpcKind === 'timeout') {
    return jsonToolErrorResult({
      status: 'unresponsive',
      reason: 'renderer_timeout',
      message:
        'NeoSQL Desktop did not respond before the renderer timeout. The request was sent once and was not retried.',
    });
  }

  return undefined;
};

const requestDesktopFocusWithoutBlockingResponse = (deps: UpstreamToolDeps): void => {
  // Intentionally fire-and-forget so focus failures never alter MCP tool responses.
  try {
    const focusRequest = deps.requestDesktopFocus?.();
    void Promise.resolve(focusRequest).catch((focusErr) => {
      logger.warn({ component: 'McpTool', err: focusErr }, 'Desktop focus request failed');
    });
  } catch (focusErr) {
    logger.warn({ component: 'McpTool', err: focusErr }, 'Desktop focus request failed');
  }
};

export const jsonToolErrorResult = (payload: unknown): ToolTextResult => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify(payload) }],
});

const textToolErrorResult = (message: string): ToolTextResult => ({
  isError: true,
  content: [{ type: 'text', text: message }],
});

const formatJacksonPrettyValue = (value: unknown, indentLevel: number): string => {
  if (Array.isArray(value)) return formatJacksonPrettyArray(value, indentLevel);
  if (value !== null && typeof value === 'object') {
    return formatJacksonPrettyObject(value as Record<string, unknown>, indentLevel);
  }
  return JSON.stringify(value);
};

const formatJacksonPrettyObject = (value: Record<string, unknown>, indentLevel: number): string => {
  const entries = Object.entries(value);
  if (entries.length === 0) return '{ }';

  const nextIndent = indent(indentLevel + 1);
  const currentIndent = indent(indentLevel);
  const lines = entries.map(
    ([key, entryValue]) =>
      `${nextIndent}${JSON.stringify(key)} : ${formatJacksonPrettyValue(
        entryValue,
        indentLevel + 1,
      )}`,
  );
  return `{\n${lines.join(',\n')}\n${currentIndent}}`;
};

const formatJacksonPrettyArray = (value: unknown[], indentLevel: number): string => {
  if (value.length === 0) return '[ ]';
  const items = value.map((entry) => formatJacksonPrettyValue(entry, indentLevel));
  return `[ ${items.join(', ')} ]`;
};

const indent = (level: number): string => '  '.repeat(level);
