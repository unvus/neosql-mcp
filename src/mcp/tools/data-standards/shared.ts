import { z } from 'zod';
import { requireAppMethod } from '../app-capabilities.js';

/**
 * Limits of the data standards tools. NeoSQL Desktop enforces the same values (and the AI chat
 * of NeoSQL uses them too), so a request that passes here is not refused there for its size.
 */
export const MAX_NAMES = 100;
export const MAX_QUERIES = 20;
export const MAX_SEARCH_LIMIT = 20;
export const DEFAULT_SEARCH_LIMIT = 10;
const MAX_TEXT_CODE_POINTS = 200;

/** A name or search term: not blank, at most 200 characters (code points, not UTF-16 units). */
export const standardsTextSchema = z
  .string()
  .refine((value) => value.trim() !== '', 'must not be blank.')
  .refine(
    (value) => [...value].length <= MAX_TEXT_CODE_POINTS,
    `must be at most ${MAX_TEXT_CODE_POINTS} characters.`,
  );

/** The data standards tools are RPC methods NeoSQL Desktop 4.6.0 and older do not have. */
export const requireDataStandardsApp = (method: string) =>
  requireAppMethod(
    method,
    'newer than 4.6.0',
    'Until then the data standards of the connection cannot be read: do not assume it has none, ' +
      'and tell the user that names and types were not checked against them.',
  );

export const DATA_STANDARDS_TIMEOUT_MS = 30_000;
