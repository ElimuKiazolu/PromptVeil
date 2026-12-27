/**
 * The sites' Copy buttons write the text the site holds: stand-ins (P9.2).
 * The page's clipboard writes (Clipboard.writeText and Clipboard.write with
 * plain text or HTML) are handed to the isolated side over the keyed
 * channel; it restores this chat's stand-ins and writes the clipboard
 * itself. The page world never receives a real value: it only hears that
 * the write is done. When the isolated side does not take it over (nothing
 * to restore, a failure, no answer in time), the page's own write goes
 * ahead as before, with stand-ins.
 */
import type { MainChannel } from './channel.ts';

/** How long a copy waits for the isolated side before writing as is. */
export const COPY_WAIT_MS = 1_500;

const TEXT_TYPES = new Set(['text/plain', 'text/html']);

type WriteText = (this: Clipboard, text: string) => Promise<void>;
type Write = (this: Clipboard, items: ClipboardItems) => Promise<void>;

function isFunction(value: unknown): value is (...args: never[]) => unknown {
  return typeof value === 'function';
}

export function wrapClipboard(win: object, channel: MainChannel): void {
  const ctor: unknown = Reflect.get(win, 'Clipboard');
  if (!isFunction(ctor)) return;
  const proto: unknown = Reflect.get(ctor, 'prototype');
  if (typeof proto !== 'object' || proto === null) return;
  const writeText: unknown = Reflect.get(proto, 'writeText');
  const write: unknown = Reflect.get(proto, 'write');

  if (isFunction(writeText)) {
    const original = writeText as WriteText;
    Object.defineProperty(proto, 'writeText', {
      configurable: true,
      writable: true,
      value: function guardedWriteText(
        this: Clipboard,
        text: unknown,
      ): Promise<void> {
        if (typeof text !== 'string') {
          return Reflect.apply(original, this, [text]) as Promise<void>;
        }
        const plain = text;
        return channel
          .copy(plain, null, COPY_WAIT_MS)
          .then((done) =>
            done ? undefined : Reflect.apply(original, this, [plain]),
          );
      },
    });
  }

  if (isFunction(write)) {
    const original = write as Write;
    Object.defineProperty(proto, 'write', {
      configurable: true,
      writable: true,
      value: async function guardedWrite(
        this: Clipboard,
        items: ClipboardItems,
      ): Promise<void> {
        const [item] = items;
        if (
          items.length !== 1 ||
          !item?.types.every((type) => TEXT_TYPES.has(type))
        ) {
          return Reflect.apply(original, this, [items]);
        }
        const read = async (type: string): Promise<string | null> =>
          item.types.includes(type) ? (await item.getType(type)).text() : null;
        const done = await channel.copy(
          await read('text/plain'),
          await read('text/html'),
          COPY_WAIT_MS,
        );
        if (!done) await Reflect.apply(original, this, [items]);
      },
    });
  }
}
