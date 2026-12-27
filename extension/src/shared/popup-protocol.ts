/**
 * The popup's question to a site's tab (tabs.sendMessage) and the answer:
 * the site's state, the last send's types and stand-ins, how many values
 * the page holds, and how many requests were stopped. No real value ever.
 */
import { isEntityType, type EntityType } from './entities.ts';
import type { SiteId } from './settings.ts';

export const POPUP_QUESTION = { promptveilPopup: 'state' } as const;

export interface PopupState {
  site: SiteId;
  paused: boolean;
  /** False when the tab cannot protect (orphaned, net missing). */
  working: boolean;
  lastSend: { type: EntityType; standIn: string }[] | null;
  /** Values masked or loaded in this page (all its chats). */
  protectedValues: number;
  blockedRequests: number;
}

export function isPopupQuestion(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>).promptveilPopup === 'state'
  );
}

export function isPopupState(value: unknown): value is PopupState {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  const count = (n: unknown): boolean =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  return (
    (r.site === 'chatgpt' || r.site === 'claude' || r.site === 'gemini') &&
    typeof r.paused === 'boolean' &&
    typeof r.working === 'boolean' &&
    (r.lastSend === null ||
      (Array.isArray(r.lastSend) &&
        r.lastSend.length <= 200 &&
        r.lastSend.every(
          (entry: unknown) =>
            typeof entry === 'object' &&
            entry !== null &&
            isEntityType((entry as Record<string, unknown>).type) &&
            typeof (entry as Record<string, unknown>).standIn === 'string',
        ))) &&
    count(r.protectedValues) &&
    count(r.blockedRequests)
  );
}
