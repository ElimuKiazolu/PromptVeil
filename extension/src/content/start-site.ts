/**
 * Everything a site's content script runs once its adapter is known: the
 * vault session, the send pipeline, the request net's verifier, notices,
 * the restorer and the model warm-up. Site-agnostic: each site's entrypoint
 * passes its adapter (selectors and URL rules) and nothing else.
 */
import { createCrossChatRestore } from '@/src/content/cross-chat.ts';
import type { SiteAdapter } from '@/src/adapters/types.ts';
import type { NetBridge } from '@/src/content/net-bridge.ts';
import { createLazyDetection } from '@/src/content/detection-loader.ts';
import { startInstance } from '@/src/content/instance.ts';
import {
  DEFAULT_PIPELINE_SETTINGS,
  effectiveHomeRegions,
  watchSettings,
  type PipelineSettings,
} from '@/src/content/settings.ts';
import { vaultLifecycle } from '@/src/content/vault-lifecycle.ts';
import { createNerClient } from '@/src/content/ner-client.ts';
import { createVaultSession } from '@/src/content/vault-session.ts';
import {
  loadCommonWords,
  loadOrdinaryWords,
  loadPublicNames,
  loadWordList,
} from '@/src/content/word-lists.ts';
import { createCarryOver } from '@/src/content/carry-over.ts';
import { isSingleWord } from '@/src/core/detect/carried.ts';
import { withoutIssued } from '@/src/core/detect/issued.ts';
import type {
  DetectionRuntime,
  ScanUrgency,
} from '@/src/core/detect/bundle.ts';
import type { Detection } from '@/src/shared/entities.ts';
import {
  createUnrestoredCheck,
  type LoadOutcome,
} from '@/src/content/unrestored-check.ts';
import { startWriteNotices } from '@/src/content/write-notices.ts';
import { createMainThreadYielder } from '@/src/content/yielder.ts';
import { createCheckpoint } from '@/src/core/detect/schedule.ts';
import { compactForm } from '@/src/core/net/compact.ts';
import { netForms } from '@/src/core/net/forms.ts';
import type { DetectionConfig } from '@/src/core/detect/bundle.ts';
import {
  checkUserTexts,
  type WriteCheckOptions,
} from '@/src/core/net/write-check.ts';
import {
  createPipeline,
  maskedBefore,
  needsMasking,
} from '@/src/core/pipeline.ts';
import {
  regionsFromLanguages,
  type CountryCode,
} from '@/src/shared/country.ts';
import { devlog } from '@/src/shared/devlog.ts';
import { isExtensionContextValid } from '@/src/shared/extension-context.ts';
import { createMessenger, PROTOCOL } from '@/src/shared/messaging.ts';
import { createNoticeLayer } from '@/src/ui/notice/layer.ts';

/** Longest wait for an idle period before loading detection anyway. */
const IDLE_TIMEOUT_MS = 2000;

/** Runs `task` when the page is idle (or after the timeout). */
function whenIdle(task: () => void): void {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(task, { timeout: IDLE_TIMEOUT_MS });
  } else {
    setTimeout(task, IDLE_TIMEOUT_MS);
  }
}

/**
 * The detection module (detector, phone metadata, country packs), built
 * apart from this script and listed as a web-accessible resource with a
 * per-session URL. Loading it after the page has started keeps document_start
 * light.
 */
function importDetectionModule(): Promise<unknown> {
  const url = browser.runtime.getURL('/detection.js');
  return import(/* @vite-ignore */ url);
}

/** What the content script context gives a site (WXT's ctx). */
export interface SiteContext {
  readonly signal: AbortSignal;
}

/**
 * Starts PromptVeil on a page of `adapter`'s site. `net` is the bridge to
 * the MAIN-world request net, started first by the entrypoint (its
 * handshake is only possible at document_start).
 */
export function startSite(
  ctx: SiteContext,
  adapter: SiteAdapter,
  net: NetBridge,
): void {
  // Until onboarding (P10) stores home regions, they come from the
  // browser's language list.
  const languageRegions = regionsFromLanguages(navigator.languages);
  const yielder = createMainThreadYielder();
  const settings = watchSettings(
    browser.storage.local,
    browser.storage.onChanged,
  );
  let current: PipelineSettings = DEFAULT_PIPELINE_SETTINGS;
  const detectionConfig = (
    from: PipelineSettings,
    regions: readonly CountryCode[],
  ): DetectionConfig => ({
    homeRegions: effectiveHomeRegions(from, regions),
    preferredRegions: regions,
    entityTypes: from.entityTypes,
    idPacks: from.idPacks,
    keepCity: from.keepCity,
    maskPrivateIps: from.maskPrivateIps,
    nerThreshold: from.nerThreshold,
    keepPublicNames: from.keepPublicNames,
  });
  // One messenger for the vault and NER requests (both to the service
  // worker, which checks that they come from this site's tab).
  const messenger = createMessenger(PROTOCOL, browser.runtime);
  const ner = createNerClient(messenger, () => performance.now());
  const detection = createLazyDetection({
    // The module is set up with the stored settings, so it waits for them.
    load: async () => {
      current = await settings.ready();
      return importDetectionModule();
    },
    create: (module) =>
      module.createDetection(
        detectionConfig(current, languageRegions),
        yielder,
        loadWordList,
        {
          batch: ner.batch,
          loadPublicNames,
          loadCommonWords,
          loadOrdinaryWords,
        },
      ),
  });
  settings.subscribe((next) => {
    current = next;
    detection.current()?.configure(detectionConfig(next, languageRegions));
  });
  // The service worker keeps the mappings; this tab holds the current
  // conversation's in memory while the page shows it.
  // Values this page has held, masked again in its later chats.
  const carry = createCarryOver();
  /**
   * A text's detections with the values masked in this page's other chats
   * added (carry-over), and without anything inside a stand-in this chat
   * issued (a detector may read a piece of one as a value).
   */
  const detectWithCarry = async (
    text: string,
    analyse: (runtime: DetectionRuntime) => Promise<Detection[]>,
  ): Promise<Detection[]> => {
    const runtime = await detection.ready();
    const found = await runtime.carried(
      text,
      carry.values(),
      await analyse(runtime),
    );
    return withoutIssued(
      text,
      found,
      session.issued().map((value) => value.standIn),
    );
  };
  const session = createVaultSession({
    adapter,
    messenger,
    beforePublish: (mappings) => {
      net.sync(mappings);
      // Names each chat decides for itself: message requests leave them to
      // the message check, which knows the conversation (every other
      // request still checks them). Single-word names: carry-over masks
      // them only as written (core/detect/carried.ts), so tier 2 must not
      // stop a message for the same word in lower case. Public names:
      // masked in one chat because of their context, kept in another.
      const names = mappings.filter(
        (mapping) => mapping.entity === 'PERSON' || mapping.entity === 'ORG',
      );
      if (names.length === 0) return;
      net.exemptFromMessages(
        names.filter((mapping) => isSingleWord(mapping.real)),
      );
      void detection
        .ready()
        .then((runtime) =>
          runtime.publicValues(
            names.map((mapping) => ({
              type: mapping.entity ?? 'PERSON',
              subtype: null,
              country: null,
              real: mapping.real,
            })),
          ),
        )
        .then(
          (flags) => {
            net.exemptFromMessages(names.filter((_, index) => flags[index]));
          },
          (error: unknown) => {
            // Not exempt: such a name stays checked everywhere (fail closed).
            devlog('public-names.failed', { error });
          },
        );
    },
    onHold: (value) => {
      carry.add(value);
    },
    onDropped: () => {
      carry.clear();
    },
    // Draft and NER results hold text of the conversation the tab leaves.
    onForget: () => {
      detection.current()?.clear();
    },
    randomUUID: () => crypto.randomUUID(),
    // Development builds: explain stand-ins left on screen after a load.
    ...(import.meta.env.DEV
      ? {
          onLoaded: (outcome: LoadOutcome) => {
            unrestoredCheck(outcome);
          },
        }
      : {}),
  });
  const unrestoredCheck = createUnrestoredCheck({
    adapter,
    source: session.source,
    signal: ctx.signal,
  });
  const pipeline = createPipeline({
    // A Send before the module is ready waits for it; if it cannot load,
    // the transform rejects and the Send is blocked.
    detect: (text) => detectWithCarry(text, (runtime) => runtime.analyse(text)),
    // A known person's single name part typed alone (P8.4).
    siteNames: {
      candidates: async (text, found) =>
        (await detection.ready()).siteNameCandidates(text, found),
      known: (items) => session.knownOnSite(items),
    },
    normalise: async (found) => (await detection.ready()).normalise(found),
    engine: async () => {
      const runtime = await detection.ready();
      return {
        load: (requests) => runtime.loadWords(requests),
        standIn: (request, seed, attempt) =>
          runtime.standIn(request, seed, attempt),
        normalise: (item, standIn) =>
          runtime.normalise({
            type: item.type,
            subtype: item.subtype,
            country: item.country,
            start: 0,
            end: standIn.length,
            value: standIn,
            confidence: 1,
            validated: false,
            source: 'rule',
            status: 'confirmed',
            alternatives: [],
          }),
      };
    },
    // Any vault failure rejects, and the Send is blocked.
    mask: (items, issue) => session.mask(items, issue),
    isIssued: (value) => session.isIssued(value),
    issued: () => session.issued(),
    peek: (items) => session.peek(items),
    // The model's results for the rewritten sentences, for the message
    // check of the request that carries them.
    rewritten: (original, rewrites) => {
      detection.current()?.rememberRewrite(original, rewrites);
    },
    entityTypes: () => current.entityTypes,
    checkpoint: () => createCheckpoint(yielder, { signal: ctx.signal }),
    clock: () => performance.now(),
    report: ({
      timings,
      masked,
      possible,
      ambiguousDates,
      cardFallbacks,
      siteReused,
      siteFallbacks,
      siteParts,
      partsSkipped,
      nextReadings,
      kept,
      carried,
      dictionary,
    }) => {
      devlog('pipeline.timing', { count: masked, timings });
      // Well-known public names left as written (counts only).
      if (kept > 0) devlog('pipeline.kept', { count: kept });
      // Spans masked as values from an earlier chat, and from name lists.
      if (carried > 0) devlog('pipeline.carried', { count: carried });
      if (dictionary > 0) {
        devlog('pipeline.dictionary', { count: dictionary });
      }
      // Not masked until the Review panel (P9); counted only.
      if (possible > 0) devlog('pipeline.possible', { count: possible });
      // Day and month read in the home region's order (counts only).
      if (ambiguousDates > 0) {
        devlog('pipeline.ambiguous-dates', { count: ambiguousDates });
      }
      // Card stand-ins taken from a related brand's test numbers.
      // New values given their site's stand-in (P8.4), and site stand-ins
      // that did not fit this chat (another one generated).
      if ((siteReused ?? 0) > 0) {
        devlog('pipeline.site-reused', { count: siteReused });
      }
      if ((siteFallbacks ?? 0) > 0) {
        devlog('pipeline.site-fallback', { count: siteFallbacks });
      }
      // Single name parts masked as a known person's, and candidates the
      // site does not know as one person's (left as written).
      if ((siteParts ?? 0) > 0) {
        devlog('pipeline.site-parts', { count: siteParts });
      }
      if ((partsSkipped ?? 0) > 0) {
        devlog('pipeline.part-skipped', { count: partsSkipped });
      }
      if (cardFallbacks > 0) {
        devlog('pipeline.card-fallback', { count: cardFallbacks });
      }
      // Masked in their span's next reading (the first had no stand-in).
      if (nextReadings > 0) {
        devlog('pipeline.next-reading', { count: nextReadings });
      }
    },
  });
  // The send pipeline's rule, applied to text written elsewhere on the
  // page (first-party writes, card editors).
  const writeCheck = async (
    urgency: ScanUrgency,
  ): Promise<WriteCheckOptions> => {
    // Waits for the module like a send does; a load failure rejects.
    const runtime = await detection.ready();
    return {
      scan: (text) => detectWithCarry(text, () => runtime.scan(text, urgency)),
      needsMasking: (found) =>
        needsMasking(
          found,
          current.entityTypes,
          (value) => session.isIssued(value),
          (kept) => maskedBefore(kept, session.issued()),
        ),
      isMaskedType: (found) => current.entityTypes.has(found.type),
    };
  };
  // First-party writes sent with fetch: the net asks whether the user's
  // text in them holds a value a send would have masked. A rejection
  // blocks the write.
  /**
   * Keyed hashes of blocking values, as the net computes them for a
   * block (tier 1: the email's compact form; tier 2: the value's net
   * forms, e.g. a phone's national number), so a notice can match what
   * was typed with what was stopped. No text leaves this function.
   */
  const hashesOf = async (values: readonly Detection[]): Promise<string[]> => {
    const runtime = await detection.ready();
    const hashes = new Set<string>();
    for (const found of values) {
      hashes.add(net.hashForm(compactForm(found.value)));
      const normalised = runtime.normalise(found);
      for (const form of netForms(found.type, found.value, normalised)) {
        hashes.add(net.hashForm(form));
      }
    }
    return [...hashes];
  };
  net.setVerifier(async (texts, category) => {
    // A message request's check runs at a Send's priority.
    const result = await checkUserTexts(
      texts,
      await writeCheck(category === 'message' ? 'message' : 'write'),
    );
    if (result.block) {
      // Which kinds stopped it (codes only), e.g. to tell a false
      // positive on a machine value from typed personal data.
      devlog('write-check.blocked', {
        category,
        kinds: result.items.map((item) =>
          item.subtype === null ? item.type : `${item.type}/${item.subtype}`,
        ),
      });
    }
    return {
      block: result.block,
      possible: result.possible,
      items: result.items,
      hashes: await hashesOf(result.values),
    };
  });
  // Tells the user when a write was stopped, and warns while they type a
  // value into a card editor (read only).
  startWriteNotices({
    adapter,
    net,
    createLayer: (onDismiss) =>
      createNoticeLayer({
        onDismiss,
        pageAnchor: () => {
          const editor = adapter.getMainComposer()?.getEditor() ?? null;
          return editor?.closest('form') ?? editor;
        },
      }),
    scanCard: async (text) =>
      (await checkUserTexts([text], await writeCheck('write'))).items,
    scanTyped: async (text) =>
      hashesOf(
        (await checkUserTexts([text], await writeCheck('write'))).values,
      ),
    signal: ctx.signal,
    now: () => performance.now(),
  });
  startInstance({
    adapter,
    transform: pipeline.transform,
    source: session.source,
    session: vaultLifecycle(session, browser.runtime),
    // Stand-ins of the site's other chats (the AI's memory), restore only.
    onReplySettled: createCrossChatRestore(session),
    net,
    isContextValid: isExtensionContextValid,
    signal: ctx.signal,
    draft: {
      prepare: async (text) => {
        await (await detection.ready()).prepare(text);
        // The vault lookup a Send of this draft needs, done ahead.
        await pipeline.prepare(text);
      },
      clear: () => {
        detection.current()?.clear();
        carry.clear();
      },
      dispose: () => {
        carry.clear();
        settings.dispose();
        detection.dispose();
        yielder.close();
      },
    },
  });

  // The model loads when the user first focuses or types in a composer,
  // so the first Send does not wait for it (and a visit without writing
  // never loads it).
  const warmNer = (event: Event): void => {
    if (adapter.composerFor(event.target) !== null) ner.warm();
  };
  for (const type of ['focusin', 'input'] as const) {
    window.addEventListener(type, warmNer, {
      capture: true,
      signal: ctx.signal,
    });
  }

  // At idle: load the module, then build its lookup tables in slices, so
  // neither the page's start nor the first Send pays for them.
  whenIdle(() => {
    if (ctx.signal.aborted) return;
    detection.start();
    detection
      .ready()
      .then((runtime) =>
        runtime.warmUp(createCheckpoint(yielder, { signal: ctx.signal })),
      )
      .then(
        () => {
          devlog('warmup.done');
        },
        (error: unknown) => {
          devlog('warmup.failed', { error });
        },
      );
  });
}
