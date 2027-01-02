/**
 * The upload guard (owner decision, 1.0.2: allow files with a clear
 * warning). When the user adds files to the chat (the file picker, a drop,
 * a paste), each is read on the device: text-based files are checked by
 * the detector (with the file's name), other files are named as not
 * checked. Files with something found, or not fully checked, get the
 * warning: "Upload anyway" or "Remove file". A file checked in full with
 * nothing found goes without one.
 *
 * The request net holds every upload until this side answers (judge): an
 * upload goes only when each file in it is one the user confirmed here,
 * identified by its size and a keyed hash of its bytes. A file still
 * being read or decided on is waited for; anything unknown, removed,
 * expired (CONFIRM_MS after the choice, UPLOAD_MAX_MS without one) or
 * added in another chat is refused. Nothing is ever rewritten or sent by
 * this side. Each file let through is logged (its types counted; never its
 * name or content).
 */
import type { Inflate } from '@/src/core/files/extract.ts';
import { extractText, kindOf } from '@/src/core/files/extract.ts';
import {
  needsWarning,
  warningText,
  type CheckedFile,
  type WarningText,
} from '@/src/core/files/warning.ts';
import type { FileIdentity } from '@/src/core/net/hash.ts';
import type { NoticeItem } from '@/src/core/notice/text.ts';
import { devlog } from '@/src/shared/devlog.ts';
import type { UploadChoice, UploadWarning } from '@/src/ui/upload/warning.ts';

/** A confirmation counts this long after the choice. */
export const CONFIRM_MS = 5 * 60_000;
/** Without a choice in this time, the file is removed (the net's cap). */
export const DECIDE_MS = 5 * 60_000;
/** Files larger than this are never identified or let through. */
export const MAX_GUARDED_BYTES = 200 * 1024 * 1024;
/** Text is checked in pieces of about this many characters. */
const SCAN_PIECE = 4_000;

export interface UploadGuardOptions {
  readonly doc: Document;
  readonly signal: AbortSignal;
  /** Size and keyed hash, as the net computes them (net bridge). */
  readonly identify: (bytes: Uint8Array) => FileIdentity;
  readonly inflate: Inflate;
  /** What the detector finds in text that the send rules would mask. */
  readonly scan: (text: string) => Promise<readonly NoticeItem[]>;
  readonly warn: (text: WarningText) => UploadWarning;
  /** A file let through after its warning (types counted). */
  readonly log: (found: readonly NoticeItem[]) => void;
  /** The chat shown now (null before a new chat has an ID). */
  readonly conversation: () => string | null;
  readonly now: () => number;
  readonly setTimer: (handler: () => void, ms: number) => void;
}

export interface UploadGuard {
  /** The net's question: may an upload with these files go? */
  judge(files: readonly FileIdentity[]): Promise<boolean>;
  /**
   * For a write the detector would block: when every blocking value is
   * part of the name of a file just added in this chat (the site sends
   * the name with the upload's details), the user's choice for those
   * files (true after "Upload anyway"); null when they are not.
   */
  namesCover(values: readonly string[]): Promise<boolean> | null;
}

type State = 'pending' | 'confirmed' | 'removed';

interface Entry {
  state: State;
  /** When a confirmation (or a pending choice) stops counting. */
  until: number;
  /** The chat it was added in (null: a new chat without an ID yet). */
  readonly conversation: string | null;
  /** Settles when the user has chosen. */
  readonly decided: Promise<void>;
}

const keyOf = (file: FileIdentity): string =>
  `${file.size.toString()}:${file.hash}`;

/** Detections as notice items, counted per type and subtype. */
export function countItems(
  found: readonly {
    type: NoticeItem['type'];
    subtype: NoticeItem['subtype'];
  }[],
): NoticeItem[] {
  const counts = new Map<string, NoticeItem>();
  for (const item of found) {
    const key = `${item.type}:${item.subtype ?? ''}`;
    const held = counts.get(key);
    counts.set(key, {
      type: item.type,
      subtype: item.subtype,
      count: (held?.count ?? 0) + 1,
    });
  }
  return [...counts.values()];
}

/** The files an event adds: a file input's, a drop's or a paste's. */
function filesOf(event: Event): File[] {
  if (event.type === 'change') {
    const target = event.composedPath()[0] ?? event.target;
    if (target instanceof HTMLInputElement && target.type === 'file') {
      return [...(target.files ?? [])];
    }
    return [];
  }
  if (event instanceof DragEvent) return [...(event.dataTransfer?.files ?? [])];
  if (event instanceof ClipboardEvent) {
    return [...(event.clipboardData?.files ?? [])];
  }
  return [];
}

/** Text in pieces of about SCAN_PIECE characters, split at line breaks. */
export function pieces(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > SCAN_PIECE) {
    const cut = rest.lastIndexOf('\n', SCAN_PIECE);
    const at = cut > SCAN_PIECE / 2 ? cut + 1 : SCAN_PIECE;
    out.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  if (rest.trim() !== '') out.push(rest);
  return out;
}

export function startUploadGuard(options: UploadGuardOptions): UploadGuard {
  const { doc, signal } = options;
  const entries = new Map<string, Entry>();
  /**
   * Names of files added lately (memory only), with the choice for the
   * batch they came in: a write of the upload's details may carry them.
   */
  const names: {
    readonly name: string;
    readonly conversation: string | null;
    readonly at: number;
    readonly decision: Promise<boolean>;
  }[] = [];
  /** Files being read and identified now (the net waits for these). */
  const identifying = new Set<Promise<void>>();

  /** What the detector finds in a file and its name. */
  const check = async (file: File, bytes: Uint8Array): Promise<CheckedFile> => {
    const facts = { name: file.name, type: file.type, size: file.size };
    const inName = await options.scan(file.name);
    const extracted = await extractText(facts, bytes, options.inflate);
    if (extracted.kind === 'unchecked') {
      return {
        kind: kindOf(facts),
        size: file.size,
        found: null,
        unchecked: extracted.reason,
        inName,
      };
    }
    const found: NoticeItem[] = [];
    for (const piece of pieces(extracted.text)) {
      found.push(...(await options.scan(piece)));
    }
    return {
      kind: kindOf(facts),
      size: file.size,
      found: countItems(
        found.flatMap((item) => Array.from({ length: item.count }, () => item)),
      ),
      truncated: extracted.truncated,
      inName,
    };
  };

  /** Registers a file as pending; its choice settles `decided`. */
  const register = (
    identity: FileIdentity,
  ): { entry: Entry; decide: (state: State) => void; fresh: boolean } => {
    const key = keyOf(identity);
    const held = entries.get(key);
    const now = options.now();
    if (
      held !== undefined &&
      held.state !== 'removed' &&
      held.until > now &&
      held.conversation === options.conversation()
    ) {
      return { entry: held, decide: () => undefined, fresh: false };
    }
    let settle: () => void = () => undefined;
    const decided = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const entry: Entry = {
      state: 'pending',
      until: now + DECIDE_MS,
      conversation: options.conversation(),
      decided,
    };
    entries.set(key, entry);
    return {
      entry,
      fresh: true,
      decide: (state) => {
        if (entry.state !== 'pending') return;
        entry.state = state;
        entry.until = options.now() + CONFIRM_MS;
        settle();
      },
    };
  };

  /** One event's files: identify, check, then warn or confirm. */
  const handle = async (files: readonly File[]): Promise<void> => {
    let settleBatch: (allowed: boolean) => void = () => undefined;
    const batch = new Promise<boolean>((resolve) => {
      settleBatch = resolve;
    });
    const at = options.now();
    for (let i = names.length - 1; i >= 0; i -= 1) {
      if ((names[i]?.at ?? 0) < at - DECIDE_MS - CONFIRM_MS) names.splice(i, 1);
    }
    for (const file of files) {
      names.push({
        name: file.name,
        conversation: options.conversation(),
        at,
        decision: batch,
      });
    }
    try {
      settleBatch(await handleBatch(files));
    } catch (error) {
      devlog('upload.failed', { error });
      settleBatch(false);
    }
  };

  /** Resolves with whether the batch's files may go. */
  const handleBatch = async (files: readonly File[]): Promise<boolean> => {
    const added: {
      file: File;
      bytes: Uint8Array | null;
      decide: (state: State) => void;
    }[] = [];
    const reading = (async () => {
      for (const file of files) {
        if (file.size > MAX_GUARDED_BYTES) {
          added.push({ file, bytes: null, decide: () => undefined });
          continue;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const registered = register(options.identify(bytes));
        // A file already confirmed (or being decided) in this chat.
        if (!registered.fresh) continue;
        added.push({ file, bytes, decide: registered.decide });
      }
    })();
    identifying.add(reading);
    try {
      await reading;
    } finally {
      identifying.delete(reading);
    }
    if (added.length === 0) {
      // Every file was added before: their earlier choice stands.
      return files.every((file) => file.size <= MAX_GUARDED_BYTES);
    }
    const removeAll = (): void => {
      for (const item of added) item.decide('removed');
    };
    try {
      const checked: CheckedFile[] = [];
      for (const item of added) {
        checked.push(
          item.bytes === null
            ? {
                kind: kindOf({
                  name: item.file.name,
                  type: item.file.type,
                  size: item.file.size,
                }),
                size: item.file.size,
                found: null,
                unchecked: 'too-large',
                inName: await options.scan(item.file.name),
              }
            : await check(item.file, item.bytes),
        );
      }
      const tooLarge = added.some((item) => item.bytes === null);
      if (!tooLarge && !checked.some(needsWarning)) {
        for (const item of added) item.decide('confirmed');
        devlog('upload.checked', { count: added.length });
        return true;
      }
      const warning = options.warn(warningText(checked, !tooLarge));
      options.setTimer(() => {
        warning.close('remove');
      }, DECIDE_MS);
      signal.addEventListener(
        'abort',
        () => {
          warning.close('remove');
        },
        { once: true },
      );
      const choice: UploadChoice = await warning.choice;
      devlog(choice === 'upload' ? 'upload.confirmed' : 'upload.removed', {
        count: added.length,
      });
      if (choice === 'remove') {
        removeAll();
        return false;
      }
      added.forEach((item, i) => {
        item.decide('confirmed');
        options.log(checked[i]?.found ?? []);
      });
      return true;
    } catch (error) {
      // A file that cannot be checked never goes out unconfirmed.
      devlog('upload.failed', { error });
      removeAll();
      return false;
    }
  };

  const onAdd = (event: Event): void => {
    const files = filesOf(event);
    if (files.length === 0) return;
    void handle(files);
  };
  const listen = { capture: true, passive: true, signal } as const;
  doc.addEventListener('change', onAdd, listen);
  doc.addEventListener('drop', onAdd, listen);
  doc.addEventListener('paste', onAdd, listen);
  // Leaving the page ends every confirmation.
  doc.defaultView?.addEventListener(
    'pagehide',
    () => {
      entries.clear();
    },
    listen,
  );

  return {
    namesCover(values) {
      if (values.length === 0) return null;
      const now = options.now();
      const here = names.filter(
        (entry) =>
          entry.conversation === options.conversation() &&
          entry.at >= now - DECIDE_MS - CONFIRM_MS,
      );
      const decisions = new Set<Promise<boolean>>();
      for (const value of values) {
        const lower = value.toLowerCase();
        const owner = here.find((entry) =>
          entry.name.toLowerCase().includes(lower),
        );
        if (owner === undefined) return null;
        decisions.add(owner.decision);
      }
      return Promise.all(decisions).then((all) => all.every(Boolean));
    },
    async judge(files) {
      // A file the page reads the moment it is added may be asked about
      // before this side has identified it.
      await Promise.all([...identifying]);
      for (const file of files) {
        const entry = entries.get(keyOf(file));
        if (entry === undefined) return false;
        if (entry.state === 'pending') await entry.decided;
        if (
          entry.state !== 'confirmed' ||
          entry.until < options.now() ||
          entry.conversation !== options.conversation()
        ) {
          return false;
        }
      }
      return true;
    },
  };
}
