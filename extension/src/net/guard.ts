import type { SiteNetRules } from '@/src/adapters/types.ts';
import {
  decideRequest,
  formsIn,
  type FormMatcher,
  type NetKnowledge,
} from '@/src/core/net/checks.ts';
import {
  createFormHasher,
  fileDigest,
  normaliseValue,
} from '@/src/core/net/hash.ts';
import { promptKey } from '@/src/core/net/prompt-field.ts';
import { createRollingHash, rollingBase } from '@/src/core/net/rolling.ts';
import { isSpikeStandIn } from '@/src/core/spike-standin.ts';
import {
  MAX_UPLOAD_FILES,
  RELEASE_MS,
  type NetBlockCause,
  type NetCategory,
  type NetForm,
  type NetTransport,
  type NetWriteCheck,
  type NetWriteResult,
} from '@/src/shared/net-protocol.ts';
import {
  captureCodecs,
  type BodyContent,
  type CodecGlobals,
  type UploadPart,
} from './body.ts';
import { startMainChannel } from './channel.ts';
import {
  loggedPath,
  requestTexts,
  type DescribedRequest,
  type PromptKnowledge,
  type WriteDescription,
} from './request.ts';
import {
  createNetProbe,
  startRedefineWatch,
  type ProbeWindow,
  type RedefineWatch,
} from './redefined.ts';
import { renameRequest, renamedBody, type RenameRequest } from './rename.ts';
import { wrapClipboard } from './clipboard.ts';
import {
  originalFunction,
  wrapNetwork,
  type AllowAnswer,
  type NetWindow,
} from './wrappers.ts';

/**
 * Longest wait without a heartbeat from the isolated side while it checks a
 * write's user text (it sends one every VERIFY_HEARTBEAT_MS while working;
 * the model's own stall limits end a stuck check with a block there).
 */
export const VERIFY_TIMEOUT_MS = 10_000;

/**
 * Longest wait for a verdict however the check progresses: long texts the
 * model has not seen (a large document card checked for the first time on
 * the target laptop) are slow, but a request held longer is blocked.
 */
export const VERIFY_MAX_MS = 120_000;

/**
 * Upload guard (1.0.2): how long an upload waits for the user's choice in
 * the file's warning (the isolated side's heartbeat keeps it waiting), and
 * the largest upload the net reads to identify (larger ones are blocked).
 */
export const UPLOAD_MAX_MS = 5 * 60_000;
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

/** The body as the dev log describes it: json, gzip-json, binary, none, … */
function bodyKind(body: BodyContent, write: WriteDescription): string {
  const parts: string[] = [];
  if (body.encoding !== null) parts.push(body.encoding);
  if (body.texts.length > 0) {
    parts.push(body.form ? 'form' : write.json ? 'json' : 'text');
  }
  if (body.skipped !== null) parts.push(body.skipped);
  return parts.length === 0 ? 'none' : parts.join('-');
}

/** Adds one keyed form to a form set. */
function addForm(
  rollingByLength: Map<number, Set<number>>,
  formHashes: Set<string>,
  form: NetForm,
): void {
  let values = rollingByLength.get(form.length);
  if (values === undefined) {
    values = new Set();
    rollingByLength.set(form.length, values);
  }
  values.add(form.roll);
  formHashes.add(form.hash);
}

/**
 * Body reasons that block a first-party write: text that could not be read
 * (too large, or behind a gzip header that does not decompress) may carry
 * typed text the site would still receive.
 */
const UNREADABLE = new Set(['too-large', 'corrupt']);

/**
 * The request safety net, installed in the page's own world at
 * document_start. It never holds a real value: only keyed hashes and keyed
 * rolling values of the forms of values the user masked, plus the email
 * stand-ins issued for them.
 *
 * First-party writes (every request that sends data to the site itself,
 * any transport) have their user text checked, with the site's escaping
 * undone: tier 1 blocks any email that is not a stand-in (synchronous, all
 * transports); for fetch, which can wait, the isolated side then runs the
 * full detector on it, and no verdict in time blocks the request. Tier 2
 * (every request, any destination): any value the user has masked in this
 * tab, in any common writing, blocks the request. The site's background
 * writes (telemetry) are also stopped by the values detected in the tab's
 * drafts, typed but not sent yet.
 */
export function installNetGuard(
  win: NetWindow &
    CodecGlobals &
    ProbeWindow & { performance: { now(): number } },
  doc: Document,
  rules: SiteNetRules,
): void {
  const standIns = new Set<string>();
  const rollingByLength = new Map<number, Set<number>>();
  const formHashes = new Set<string>();
  const messageExempt = new Set<string>();
  /** The user's never-mask values (keyed forms), as their rules say now. */
  const exempt = new Set<string>();
  /**
   * Values the user let go as written in one prompt: by the prompt's keyed
   * hash, with the time they stop counting.
   */
  const releases = new Map<string, { forms: Set<string>; until: number }>();
  /** The user paused PromptVeil for the site (settings). */
  let paused = false;
  /** The user's email policy for tier 1 (FB-1). */
  const emailPolicy: { mode: 'all' | 'only' | 'off'; only: Set<string> } = {
    mode: 'all',
    only: new Set(),
  };
  /**
   * Forms of the values in the tab's drafts (typed, not masked or sent),
   * replaced as a whole on each update; background writes only.
   */
  const draft: {
    rollingByLength: Map<number, Set<number>>;
    formHashes: Set<string>;
  } = { rollingByLength: new Map(), formHashes: new Set() };
  /** The always-mask custom terms (F6), replaced as a whole. */
  const terms: {
    rollingByLength: Map<number, Set<number>>;
    formHashes: Set<string>;
  } = { rollingByLength: new Map(), formHashes: new Set() };
  /**
   * Development builds: the assisted live checks' audit set (the run's
   * fictional values), replaced as a whole; observed, never blocking.
   */
  const audit: {
    rollingByLength: Map<number, Set<number>>;
    formHashes: Set<string>;
  } = { rollingByLength: new Map(), formHashes: new Set() };
  /** Keyed hashes of texts the tab sent (prompt-field.ts). */
  const promptHashes = new Set<string>();
  /** The hash of the text the tab sent last. */
  let latestPromptHash: string | null = null;
  /** The field path that held the text the tab sent last. */
  let learnedPromptPath: string | null = null;
  let matcher: FormMatcher | null = null;
  /** The channel key, for the files' keyed hashes (upload guard). */
  let fileKey: string | null = null;
  const setTimer = originalFunction(win, 'setTimeout');
  const now = originalFunction(win.performance, 'now');
  const codecs = captureCodecs(win);

  const knowledge: NetKnowledge = {
    standIns,
    isStandIn: isSpikeStandIn,
    rollingByLength,
    formHashes,
    messageExempt,
    exempt,
    emailPolicy,
    draft,
    terms,
    get matcher() {
      return matcher;
    },
  };

  const channel = startMainChannel(doc, {
    onKey(key) {
      fileKey = key;
      matcher = {
        rolling: createRollingHash(rollingBase(key)),
        hash: createFormHasher(key),
      };
    },
    onAdd(addition) {
      for (const form of addition.forms) {
        addForm(rollingByLength, formHashes, form);
      }
      for (const s of addition.standIns) {
        standIns.add(normaliseValue('email', s));
      }
      for (const hash of addition.messageExempt) messageExempt.add(hash);
      for (const hash of addition.exempt) exempt.add(hash);
      for (const hash of addition.revoked) exempt.delete(hash);
      const until = now.call(win.performance) + RELEASE_MS;
      for (const release of addition.releases) {
        releases.set(release.prompt, { forms: new Set(release.forms), until });
      }
      for (const hash of addition.prompts) {
        promptHashes.add(hash);
        latestPromptHash = hash;
      }
      // Confirms delivery, so a live test can tell whether tier 2 is armed.
      if (import.meta.env.DEV) {
        channel.report({ event: 'net.added', count: formHashes.size });
      }
    },
    onPause(update) {
      paused = update.paused;
    },
    onPolicy(update) {
      emailPolicy.mode = update.email;
      emailPolicy.only = new Set(update.only);
    },
    onDraft(update) {
      draft.rollingByLength.clear();
      draft.formHashes.clear();
      for (const form of update.forms) {
        addForm(draft.rollingByLength, draft.formHashes, form);
      }
    },
    onTerms(update) {
      terms.rollingByLength.clear();
      terms.formHashes.clear();
      for (const form of update.forms) {
        addForm(terms.rollingByLength, terms.formHashes, form);
      }
    },
    ...(import.meta.env.DEV
      ? {
          onAudit(update: { forms: readonly NetForm[] }) {
            audit.rollingByLength.clear();
            audit.formHashes.clear();
            for (const form of update.forms) {
              addForm(audit.rollingByLength, audit.formHashes, form);
            }
          },
        }
      : {}),
    setTimer(handler, ms) {
      Reflect.apply(setTimer, win, [handler, ms]);
    },
    now: () => now.call(win.performance),
  });

  // The sites' Copy buttons: real values go on the clipboard (P9.2).
  wrapClipboard(win, channel);

  /**
   * Reports a block with its cause, so the isolated side can explain it:
   * counts and keyed hashes only, never content.
   */
  const blocked = (
    tier: 1 | 2,
    category: NetCategory,
    transport: NetTransport,
    cause: NetBlockCause,
    found: { emails?: number; forms?: readonly string[] } = {},
  ): false => {
    channel.report({
      event: 'net.blocked',
      tier,
      category,
      transport,
      cause,
      emails: found.emails ?? 0,
      forms: [...(found.forms ?? [])],
    });
    return false;
  };

  /** One dev-log line per first-party write: no values, ever. */
  const logWrite = (
    request: DescribedRequest,
    write: WriteDescription,
    transport: NetTransport,
    checked: NetWriteCheck,
    result: NetWriteResult,
  ): void => {
    if (!import.meta.env.DEV || request.url === null) return;
    channel.report({
      event: 'net.write',
      method: request.method,
      path: loggedPath(request.url),
      transport,
      category: write.surface,
      fields: [...write.fields],
      body: bodyKind(request.body, write),
      checked,
      result,
    });
  };

  /**
   * The isolated side's full check of a write's user text (fetch, and
   * asynchronous XHR message requests, whose send is held meanwhile).
   */
  const verify = async (
    request: DescribedRequest,
    write: WriteDescription,
    transport: NetTransport,
  ): Promise<boolean> => {
    const started = now.call(win.performance);
    const outcome = await channel.verify(write.full, write.surface, {
      stallMs: VERIFY_TIMEOUT_MS,
      maxMs: VERIFY_MAX_MS,
    });
    const ms = now.call(win.performance) - started;
    channel.report({ event: 'net.verified', ms, block: outcome.block });
    if (outcome.block) {
      logWrite(request, write, transport, 'full', 'block');
      return blocked(1, write.surface, transport, 'verified');
    }
    logWrite(
      request,
      write,
      transport,
      'full',
      outcome.possible > 0 ? 'possible' : 'pass',
    );
    return true;
  };

  /** What the net knows of the texts the tab sent (prompt-field.ts). */
  const promptKnowledge = (): PromptKnowledge => {
    const keyOf = (text: string): string | null =>
      matcher === null ? null : matcher.hash(promptKey(text));
    return {
      isPrompt: (text) => {
        const hash = keyOf(text);
        return hash !== null && promptHashes.has(hash);
      },
      isLatest: (text) =>
        latestPromptHash !== null && keyOf(text) === latestPromptHash,
      learned: learnedPromptPath,
    };
  };

  /**
   * A chat rename the site's rules pin exactly (rename.ts): the isolated
   * side checks the title and, when it holds values to mask, masks them into
   * the renamed chat and answers with the stand-in title. The request goes
   * with that title once the synchronous checks pass on the new body; any
   * failure or a block from either side blocks it.
   */
  const renameWrite = async (
    request: DescribedRequest,
    write: WriteDescription,
    transport: NetTransport,
    rename: RenameRequest,
  ): Promise<AllowAnswer> => {
    const started = now.call(win.performance);
    const outcome = await channel.verify(
      [rename.title],
      write.surface,
      { stallMs: VERIFY_TIMEOUT_MS, maxMs: VERIFY_MAX_MS },
      rename.conversation,
    );
    const ms = now.call(win.performance) - started;
    channel.report({ event: 'net.verified', ms, block: outcome.block });
    if (outcome.block) {
      logWrite(request, write, transport, 'full', 'block');
      return blocked(1, write.surface, transport, 'verified');
    }
    const body =
      outcome.title === undefined ? null : renamedBody(rename, outcome.title);
    const sent: DescribedRequest =
      body === null
        ? request
        : { ...request, body: { ...request.body, texts: [body] } };
    const texts = requestTexts(sent, rules, promptKnowledge());
    const verdict = decideRequest(
      { all: texts.all, user: texts.write?.user ?? null },
      knowledge,
      false,
      false,
      undefined,
      // The full check has just read the title.
      false,
    );
    if (verdict.block) {
      logWrite(request, write, transport, 'full', 'block');
      return verdict.tier === 1
        ? blocked(1, write.surface, transport, 'email', {
            emails: verdict.emails,
            forms: verdict.forms,
          })
        : blocked(2, write.surface, transport, 'masked', {
            forms: verdict.forms,
          });
    }
    logWrite(
      request,
      write,
      transport,
      'full',
      body !== null ? 'masked' : outcome.possible > 0 ? 'possible' : 'pass',
    );
    return body === null ? true : { body };
  };

  /**
   * Development builds, assisted live checks: reports a request that goes
   * out carrying a form of the audit set, as it is sent (a rename with its
   * rewritten body); blocked requests send nothing. Observation only: the
   * answer is returned unchanged.
   */
  const audited = (
    request: DescribedRequest,
    transport: NetTransport,
    answer: AllowAnswer,
  ): AllowAnswer => {
    if (answer === false || audit.formHashes.size === 0 || matcher === null) {
      return answer;
    }
    const sent: DescribedRequest =
      answer === true
        ? request
        : { ...request, body: { ...request.body, texts: [answer.body] } };
    // A request the audit cannot read is reported with no forms, so the
    // assisted run can say what it could not check.
    let forms: string[] | null;
    try {
      forms = formsIn(
        requestTexts(sent, rules, promptKnowledge()).all,
        audit,
        matcher,
      );
    } catch {
      forms = null;
    }
    if ((forms === null || forms.length > 0) && request.url !== null) {
      channel.report({
        event: 'net.audit',
        forms: forms ?? [],
        transport,
        method: request.method,
        host: request.url.hostname,
        path: loggedPath(request.url),
      });
    }
    return answer;
  };

  // Development builds: the diagnostic that reports guarded properties the
  // page changed (absent from production).
  const probe = import.meta.env.DEV ? createNetProbe() : undefined;
  let watch: RedefineWatch | null = null;

  /**
   * The forms the user let go as written in a message request's prompt:
   * only for a prompt string that is that very text.
   */
  const releasedIn = (prompts: readonly string[]): ReadonlySet<string> => {
    const out = new Set<string>();
    if (releases.size === 0 || matcher === null) return out;
    const at = now.call(win.performance);
    for (const [hash, release] of releases) {
      if (release.until < at) releases.delete(hash);
    }
    for (const text of prompts) {
      const release = releases.get(matcher.hash(promptKey(text)));
      if (release !== undefined) {
        for (const form of release.forms) out.add(form);
      }
    }
    return out;
  };

  const check = (
    request: DescribedRequest,
    transport: NetTransport,
    /** Its files are ones the user confirmed (upload guard). */
    confirmedUpload = false,
  ): AllowAnswer | Promise<AllowAnswer> => {
    let category: NetCategory = 'other';
    try {
      const texts = requestTexts(request, rules, promptKnowledge());
      const { write } = texts;
      category = write?.surface ?? 'other';
      const promptField = write?.promptField ?? null;
      if (promptField !== null) {
        // Only the text sent last teaches the path: an earlier one may
        // be in the history the request carries.
        if (promptField.latest !== null) {
          learnedPromptPath = promptField.latest;
        }
        if (import.meta.env.DEV) {
          channel.report({
            event: 'net.prompt-field',
            path: promptField.path,
            by: promptField.by,
          });
        }
      }
      const { skipped } = request.body;
      if (skipped !== null) {
        channel.report({
          event: 'net.skipped-binary',
          category,
          transport,
          reason: skipped,
        });
      }
      // Fetch can wait for the full check; so can an asynchronous XHR to
      // a message endpoint (its send is held). A synchronous one cannot,
      // and is blocked.
      const xhrMessage = transport === 'xhr' && category === 'message';
      const checked: NetWriteCheck =
        write === null || write.skipped
          ? 'skipped'
          : transport === 'fetch' ||
              (xhrMessage && request.synchronous !== true)
            ? 'full'
            : 'sync';
      if (
        write !== null &&
        !write.skipped &&
        xhrMessage &&
        request.synchronous === true
      ) {
        logWrite(request, write, transport, checked, 'block');
        return blocked(1, category, transport, 'unreadable');
      }
      // Text that looks URL-encoded but does not decode: the server may
      // read what the net cannot. Binary bodies are not text and pass
      // as before (skip=binary).
      if (write?.unreadable === true) {
        logWrite(request, write, transport, checked, 'block');
        return blocked(1, category, transport, 'unreadable');
      }
      if (
        write !== null &&
        !write.skipped &&
        skipped !== null &&
        !confirmedUpload
      ) {
        if (UNREADABLE.has(skipped)) {
          logWrite(request, write, transport, checked, 'block');
          return blocked(1, category, transport, 'unreadable');
        }
      }
      // A chat rename pinned by the site's rules (fetch, which can wait):
      // masked instead of blocked (P8.4). Any other shape goes on below.
      const rename =
        transport === 'fetch' && write !== null && !write.skipped
          ? renameRequest(request, rules)
          : null;
      if (rename !== null && write !== null) {
        return renameWrite(request, write, transport, rename);
      }
      // The site's own reads (GET, HEAD: a search, suggestions as the user
      // types) carry text in their URL: checked against the masked values
      // and the drafts' values (tier 2, silent), never the full check.
      if (
        write === null &&
        request.url !== null &&
        (request.method === 'GET' || request.method === 'HEAD') &&
        rules.isFirstPartyWrite(request.url, 'POST')
      ) {
        category = 'read';
      }
      const verdict = decideRequest(
        {
          all: texts.all,
          user: write === null || write.skipped ? null : write.user,
        },
        knowledge,
        category === 'message',
        category === 'background' || category === 'read',
        category === 'message' && write !== null
          ? releasedIn(write.user)
          : undefined,
        checked !== 'full',
      );
      if (verdict.block) {
        if (write !== null)
          logWrite(request, write, transport, checked, 'block');
        return verdict.tier === 1
          ? blocked(1, category, transport, 'email', {
              emails: verdict.emails,
              forms: verdict.forms,
            })
          : blocked(2, category, transport, 'masked', {
              forms: verdict.forms,
            });
      }
      if (write === null) return true;
      if (import.meta.env.DEV && category === 'message') {
        channel.report({ event: 'net.checked', category, transport });
        watch?.onRequest();
      }
      // Only fetch and held XHR messages wait; the rest keep the checks
      // above.
      if (checked === 'full' && write.full.length > 0) {
        return verify(request, write, transport);
      }
      logWrite(request, write, transport, checked, 'pass');
      return true;
    } catch {
      // A request the net cannot inspect does not go out; the failure is
      // reported, never ignored.
      channel.report({ event: 'net.failed', category, transport });
      return false;
    }
  };

  /**
   * The parts of an upload the user must have confirmed: every part of a
   * request to one of the site's pinned upload endpoints, and the File
   * parts of any other first-party write; null for any other request.
   */
  const uploadOf = (request: DescribedRequest): UploadPart[] | null => {
    const { url } = request;
    if (url === null) return null;
    const parts = request.parts ?? [];
    const pinned = (rules.uploads ?? []).some(
      (upload) =>
        upload.method === request.method &&
        upload.host.test(url.hostname) &&
        upload.path.test(url.pathname),
    );
    if (pinned) return [...parts];
    const files = parts.filter((part) => part.file);
    return files.length > 0 && rules.isFirstPartyWrite(url, request.method)
      ? files
      : null;
  };

  /** The bytes of an upload part (read in full; size-checked first). */
  const bytesOfPart = async (part: UploadPart): Promise<Uint8Array> => {
    if (part.data instanceof Uint8Array) return part.data;
    if (part.data instanceof Blob) return codecs.blobBytes(part.data);
    return codecs.requestBytes(part.data);
  };

  /**
   * An upload goes only when the isolated side says every file in it is
   * one the user confirmed in its warning (size and keyed hash; nothing
   * is rewritten). Transports that cannot wait, an upload without a file
   * body, one too large to read and any failure block it. A confirmed
   * upload then gets the usual checks of its other text.
   */
  const uploadDecision = async (
    request: DescribedRequest,
    transport: NetTransport,
    parts: readonly UploadPart[],
  ): Promise<AllowAnswer> => {
    const started = now.call(win.performance);
    const refuse = (): false => {
      channel.report({
        event: 'net.upload',
        files: Math.min(parts.length, MAX_UPLOAD_FILES),
        ms: now.call(win.performance) - started,
        allowed: false,
      });
      return blocked(1, 'write', transport, 'upload');
    };
    const key = fileKey;
    if (key === null || parts.length === 0 || parts.length > MAX_UPLOAD_FILES) {
      return refuse();
    }
    const files: { size: number; hash: string }[] = [];
    try {
      for (const part of parts) {
        const size =
          part.data instanceof Uint8Array
            ? part.data.byteLength
            : part.data instanceof Blob
              ? part.data.size
              : null;
        if (size !== null && size > MAX_UPLOAD_BYTES) return refuse();
        const bytes = await bytesOfPart(part);
        if (bytes.byteLength > MAX_UPLOAD_BYTES) return refuse();
        files.push({ size: bytes.byteLength, hash: fileDigest(key, [bytes]) });
      }
    } catch {
      return refuse();
    }
    const allowed = await channel.upload(files, {
      stallMs: VERIFY_TIMEOUT_MS,
      maxMs: UPLOAD_MAX_MS,
    });
    if (!allowed) return refuse();
    channel.report({
      event: 'net.upload',
      files: files.length,
      ms: now.call(win.performance) - started,
      allowed: true,
    });
    return check(request, transport, true);
  };

  const decide = (
    request: DescribedRequest,
    transport: NetTransport,
  ): AllowAnswer | Promise<AllowAnswer> => {
    // The user paused PromptVeil for this site (settings): nothing is
    // checked until they resume.
    if (paused) return true;
    let parts: UploadPart[] | null;
    try {
      parts = uploadOf(request);
    } catch {
      channel.report({ event: 'net.failed', category: 'write', transport });
      return false;
    }
    if (parts === null) return check(request, transport);
    // Only fetch and asynchronous XHR can wait for the user's choice.
    if (
      transport !== 'fetch' &&
      !(transport === 'xhr' && request.synchronous !== true)
    ) {
      channel.report({
        event: 'net.upload',
        files: Math.min(parts.length, MAX_UPLOAD_FILES),
        ms: 0,
        allowed: false,
      });
      return blocked(1, 'write', transport, 'upload');
    }
    return uploadDecision(request, transport, parts);
  };

  const properties = wrapNetwork(
    win,
    codecs,
    import.meta.env.DEV
      ? (request: DescribedRequest, transport: NetTransport) => {
          const answer = decide(request, transport);
          return answer instanceof Promise
            ? answer.then((settled) => audited(request, transport, settled))
            : audited(request, transport, answer);
        }
      : decide,
    probe,
  );
  if (import.meta.env.DEV && probe !== undefined) {
    watch = startRedefineWatch(win, properties, probe, {
      setTimer(handler, ms) {
        Reflect.apply(setTimer, win, [handler, ms]);
      },
      now: () => now.call(win.performance),
      report(report) {
        channel.report({ event: 'net.redefined', ...report });
      },
    });
  }
}
