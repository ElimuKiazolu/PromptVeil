/**
 * Requests only the extension's own pages (the options page, the popup)
 * may make to the service worker: deleting all data. Never content scripts
 * (the service worker checks the sender: no tab, an extension page URL).
 */
import type { ProtocolSpec } from './messaging.ts';

export type DeleteAllResponse = { status: 'ok' } | { status: 'error' };

export interface AdminProtocol {
  'admin.deleteAll': {
    request: Record<string, never>;
    response: DeleteAllResponse;
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const ADMIN_PROTOCOL: ProtocolSpec<AdminProtocol> = {
  'admin.deleteAll': {
    request: (value): value is Record<string, never> =>
      isObject(value) && Object.keys(value).length === 0,
    response: (value): value is DeleteAllResponse =>
      isObject(value) && (value.status === 'ok' || value.status === 'error'),
  },
};
