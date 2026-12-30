/**
 * The privacy log's messages (see src/core/vault/log.ts). A site's content
 * script adds rows for its own site; only the options page lists, clears
 * and shows a row's real values (the service worker checks the sender).
 */
import {
  isLogEntry,
  LOG_ACTIONS,
  type LogAction,
  type LogEntry,
  type LogRow,
} from '../core/vault/log.ts';
import type { ProtocolSpec } from './messaging.ts';
import { isVaultFailure, type VaultFailure } from './vault-protocol.ts';

export interface LogListRequest {
  site?: string;
  action?: LogAction;
  from?: number;
  to?: number;
}

export type LogListResponse = { status: 'ok'; rows: LogRow[] } | VaultFailure;
export type LogCountResponse = { status: 'ok'; rows: number } | VaultFailure;
export type LogDoneResponse = { status: 'ok' } | VaultFailure;
export type LogRevealResponse =
  { status: 'ok'; values: { standIn: string; real: string }[] } | VaultFailure;

export interface LogProtocol {
  'log.add': { request: LogEntry; response: LogDoneResponse };
  'log.list': { request: LogListRequest; response: LogListResponse };
  'log.clear': { request: Record<string, never>; response: LogDoneResponse };
  'log.count': { request: Record<string, never>; response: LogCountResponse };
  'log.reveal': { request: { id: number }; response: LogRevealResponse };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isDone = (value: unknown): value is LogDoneResponse =>
  isObject(value) && (value.status === 'ok' || isVaultFailure(value));

export const LOG_PROTOCOL: ProtocolSpec<LogProtocol> = {
  'log.add': { request: isLogEntry, response: isDone },
  'log.list': {
    request: (value): value is LogListRequest =>
      isObject(value) &&
      (value.site === undefined || typeof value.site === 'string') &&
      (value.action === undefined ||
        (LOG_ACTIONS as readonly unknown[]).includes(value.action)) &&
      (value.from === undefined || typeof value.from === 'number') &&
      (value.to === undefined || typeof value.to === 'number'),
    response: (value): value is LogListResponse =>
      isObject(value) &&
      (value.status === 'ok'
        ? Array.isArray(value.rows) &&
          value.rows.every(
            (row: unknown) =>
              isLogEntry(row) &&
              typeof (row as { id?: unknown }).id === 'number',
          )
        : isVaultFailure(value)),
  },
  'log.clear': {
    request: (value): value is Record<string, never> =>
      isObject(value) && Object.keys(value).length === 0,
    response: isDone,
  },
  'log.count': {
    request: (value): value is Record<string, never> =>
      isObject(value) && Object.keys(value).length === 0,
    response: (value): value is LogCountResponse =>
      isObject(value) &&
      (value.status === 'ok'
        ? Number.isSafeInteger(value.rows) && Number(value.rows) >= 0
        : isVaultFailure(value)),
  },
  'log.reveal': {
    request: (value): value is { id: number } =>
      isObject(value) && Number.isSafeInteger(value.id),
    response: (value): value is LogRevealResponse =>
      isObject(value) &&
      (value.status === 'ok'
        ? Array.isArray(value.values) &&
          value.values.every(
            (entry: unknown) =>
              isObject(entry) &&
              typeof entry.standIn === 'string' &&
              typeof entry.real === 'string',
          )
        : isVaultFailure(value)),
  },
};
