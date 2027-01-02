/**
 * Everything a site's content script runs once its adapter is known: the
 * vault session, the send pipeline, the request net's verifier, notices,
 * the restorer and the model warm-up. Site-agnostic: each site's entrypoint
 * passes its adapter (selectors and URL rules) and nothing else.
 */
import { createCrossChatRestore } from '@/src/content/cross-chat.ts';
import type { TitleRestorer } from '@/src/content/title-restorer.ts';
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
import { carriedKey, isSingleWord } from '@/src/core/detect/carried.ts';
import { heldNameParts } from '@/src/core/detect/names/site-parts.ts';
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
  type IssuedStandIn,
  type PipelineOptions,
} from '@/src/core/pipeline.ts';
import {
  activeConversationId,
  isSiteConversationId,
} from '@/src/shared/conversation-id.ts';
import type { MaskItem } from '@/src/shared/vault-protocol.ts';
import type { VerifierResult } from '@/src/content/net-bridge.ts';
import type { Replacement, StandInMapping } from '@/src/core/restore/index.ts';
import {
  regionsFromLanguages,
  type CountryCode,
} from '@/src/shared/country.ts';
import { devlog } from '@/src/shared/devlog.ts';
import { isExtensionContextValid } from '@/src/shared/extension-context.ts';
import { createMessenger, PROTOCOL } from '@/src/shared/messaging.ts';
import { createNoticeLayer } from '@/src/ui/notice/layer.ts';
import {
  alwaysValues,
  applyPolicies,
  isAlwaysMasked,
  isLetThrough,
} from '@/src/core/policy/apply.ts';
import { policyKey } from '@/src/core/policy/types.ts';
import { withTerms } from '@/src/core/policy/terms.ts';
import { ConceptBlockedError } from '@/src/core/concepts/types.ts';
import { CONCEPT_THRESHOLD } from '@/src/shared/embed-model.ts';
import {
  MAX_LOG_STAND_INS,
  type LogAction,
  type LogEntry,
} from '@/src/core/vault/log.ts';
import type { RiskResult } from '@/src/core/risk/score.ts';
import type { MaskedEntry } from '@/src/core/pipeline.ts';
import { createRestoreMatcher } from '@/src/core/restore/index.ts';
import type { EntityType } from '@/src/shared/entities.ts';
import type { ValuePolicy } from '@/src/core/policy/types.ts';
import { reasonFor } from '@/src/core/review/types.ts';
import { promptKey } from '@/src/core/net/prompt-field.ts';
import { SITE_NAMES } from '@/src/core/notice/text.ts';
import type { StandInProblem } from '@/src/core/surrogate/own.ts';
import { createPolicyClient } from './policies.ts';
import { createConceptClient } from './concepts.ts';
import { startCopyRestore } from './copy-restore.ts';
import { startRenameBox } from './rename-box.ts';
import {
  isPopupQuestion,
  type PopupState,
} from '@/src/shared/popup-protocol.ts';
import { startInPageUi } from './in-page-ui.ts';
import { isPausedFor, pauseEndsFor } from './settings.ts';
import { restoredGroups } from './restore-log.ts';
import { policyModeOf } from '@/src/shared/settings-store.ts';
import type { TypePolicyMode } from '@/src/shared/settings.ts';
import { assistHooks } from './assist-hooks.ts';
import { countItems, startUploadGuard } from './upload-guard.ts';
import { platformInflate } from './inflate.ts';
import { installAssist } from './assist.ts';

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
 * Mappings for values masked into another chat of the site (a rename), so
 * the net knows them: the real values' forms (blocked elsewhere) and email
 * stand-ins (let through by tier 1). Not restored from here.
 */
function learnedMappings(
  items: readonly MaskItem[],
  standIns: readonly IssuedStandIn[],
): StandInMapping[] {
  return items.flatMap((item, index) => {
    const standIn = standIns[index];
    if (standIn === undefined) return [];
    return [
      {
        standIn: standIn.value,
        real: item.value,
        boundary: item.type === 'EMAIL' ? 'email' : 'word',
        netForms: netForms(item.type, item.value, item.normalised),
        entity: item.type,
      },
    ];
  });
}
/**
 * Starts PromptVeil on a page of `adapter`'s site. `net` is the bridge to
 * the MAIN-world request net, started first by the entrypoint (its
 * handshake is only possible at document_start).
 */
/**
 * Longest a rename's masking may take (vault requests time out after 15 s,
 * the model's stall limits end a stuck analysis); past it the rename is
 * blocked. The net's own limits (10 s without a heartbeat, 120 s in all)
 * still bound every held write.
 */
export const RENAME_MASK_TIMEOUT_MS = 30_000;

/** The work's result, or null when it takes longer than `ms`. */
function withinTime<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      resolve(null);
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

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
    adapter.id,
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
  // Development builds: the assisted live checks (dev panel live-check).
  if (import.meta.env.DEV) installAssist(adapter.id, net);
  const ner = createNerClient(messenger, () => performance.now());
  // The user's per-value rules (Review panel; options page later).
  const policies = createPolicyClient({
    site: adapter.id,
    messenger,
    runtime: browser.runtime,
    // The site's active work profile, as the settings say now.
    profile: () => current.profile.id,
  });
  void policies.ready().catch(() => undefined);
  // The user's concepts (FB-1.4; options page): inert while there are none.
  const concepts = createConceptClient({
    messenger,
    runtime: browser.runtime,
    profile: () => current.profile.id,
  });
  void concepts.ready().catch(() => undefined);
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
          embed: ner.embed,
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
  /** Restores chat titles once the net is ready (startInstance). */
  let titleRestorer: TitleRestorer | null = null;
  /**
   * A text's detections with the values masked in this page's other chats
   * added (carry-over), and without anything inside a stand-in this chat
   * issued (a detector may read a piece of one as a value).
   */
  const detectWithCarry = async (
    text: string,
    analyse: (runtime: DetectionRuntime) => Promise<Detection[]>,
    /** False: private topics by keywords only (judged at the send). */
    topicsByMeaning = true,
  ): Promise<Detection[]> => {
    const runtime = await detection.ready();
    // The user's rules: a list that cannot be read blocks (fail closed).
    const rules = await policies.ready();
    // Values of the chat shown now keep their old guard (P8.6); values
    // from the page's other chats get the ordinary-word guard and cues.
    const here = new Set(
      session
        .issued()
        .map((value) => `${value.type}\u0000${carriedKey(value.real)}`),
    );
    const found = await runtime.carried(
      text,
      [
        ...carry.values().map((value) => ({
          ...value,
          here: here.has(
            `${value.type}\u0000${value.key ?? carriedKey(value.real)}`,
          ),
        })),
        // Always-mask values wherever they appear (also where the model
        // misses them).
        ...alwaysValues(rules),
      ],
      await analyse(runtime),
    );
    // The user's custom terms (F6): always terms found as words, values
    // inside a never term dropped.
    const termed = withTerms(
      text,
      found,
      rules.terms('always_mask'),
      rules.terms('never_mask'),
    );
    const applied = applyPolicies(
      termed,
      rules,
      (value) => runtime.normalise(value),
      modeOf,
    );
    const detections = withoutIssued(
      text,
      applied.detections,
      session.issued().map((value) => value.standIn),
    );
    // The user's concepts (FB-1.4): a list that cannot be read blocks.
    const inForce = await concepts.ready();
    if (inForce.length === 0) return detections;
    const about = await runtime.concepts(
      text,
      inForce,
      CONCEPT_THRESHOLD,
      session.issued().map((value) => value.standIn),
      topicsByMeaning,
    );
    if (about.blocked.length > 0) {
      devlog('concept.blocked', { count: about.blocked.length });
      throw new ConceptBlockedError(about.blocked.length);
    }
    const sentences = about.detections.filter(
      (sentence) => !session.isIssued(sentence.value),
    );
    return [...detections, ...sentences].sort(
      (a, b) => a.start - b.start || b.end - a.end,
    );
  };
  /**
   * Values the user let go as written in a prompt (the Review panel), by
   * the prompt's key: the message check of exactly that text lets them
   * through, as the net does (src/net/guard.ts).
   */
  const releases = new Map<string, { keys: Set<string>; until: number }>();
  const RELEASE_MS = 120_000;
  const releasedFor = (text: string): Set<string> | null => {
    const now = performance.now();
    for (const [key, entry] of releases) {
      if (entry.until < now) releases.delete(key);
    }
    return releases.get(promptKey(text))?.keys ?? null;
  };
  /**
   * Prompts this tab's pipeline produced (by key), for RELEASE_MS: the
   * message check of exactly such a prompt matches private topics by
   * keywords only. Their meaning was judged on the text as the user wrote
   * it; the masked text reads differently (names replaced, sentences
   * joined as the site serialises them), and judging it again by meaning
   * could stop the very message the send approved.
   */
  const judged = new Map<string, number>();
  const isJudged = (text: string): boolean => {
    const now = performance.now();
    for (const [key, until] of judged) {
      if (until < now) judged.delete(key);
    }
    return judged.has(promptKey(text));
  };
  const site = adapter.id;
  const session = createVaultSession({
    adapter,
    messenger,
    beforePublish: (mappings) => {
      net.sync(mappings);
      refreshProtection();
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
      titleRestorer?.reset();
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
  const pipelineOptions: PipelineOptions = {
    // A Send before the module is ready waits for it; if it cannot load,
    // the transform rejects and the Send is blocked.
    detect: (text) => detectWithCarry(text, (runtime) => runtime.analyse(text)),
    // A known person's single name part typed alone (P8.4).
    siteNames: {
      candidates: async (text, found) =>
        (await detection.ready()).siteNameCandidates(
          text,
          found,
          heldNameParts(session.issued()),
        ),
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
    // The user's own stand-ins (FB-3), from their always-mask rules.
    ownStandIn: (item) =>
      policies.current()?.find(item.type, item.normalised)?.standIn ??
      undefined,
    review: (request) => ui.review(request),
    masked: (entries) => {
      ui.lastSend(entries);
      pendingLog.masked = entries;
    },
    preview: (items, issue) => session.preview(items, issue),
    // The risk meter (TR-K1–K3), from the settings in force.
    risk: () => current.all.riskMeter,
    released: (sent, items) => {
      pendingLog.released = items.map((item) => item.type);
      releases.set(promptKey(sent), {
        keys: new Set(
          items.map((item) => policyKey(item.type, item.normalised)),
        ),
        until: performance.now() + RELEASE_MS,
      });
      net.release(
        sent,
        items.flatMap((item) => [
          compactForm(item.value),
          ...netForms(item.type, item.value, item.normalised),
        ]),
      );
    },
    reasonOf: (found) => {
      const rules = policies.current();
      const runtime = detection.current();
      if (
        rules !== null &&
        runtime !== null &&
        isAlwaysMasked(found, rules, (value) => runtime.normalise(value))
      ) {
        return 'your-list';
      }
      return reasonFor(found.source);
    },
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
      released,
      risk,
    }) => {
      devlog('pipeline.timing', { count: masked, timings });
      ui.masked(masked, risk?.level);
      // The privacy log: types, counts, stand-ins and the risk's names.
      if (pendingLog.masked.length > 0) {
        logEvent(
          'masked',
          pendingLog.masked.map((entry) => entry.type),
          pendingLog.masked.map((entry) => entry.standIn),
          risk,
        );
      }
      if (pendingLog.released.length > 0) {
        logEvent('released', pendingLog.released, [], risk);
      }
      pendingLog.masked = [];
      pendingLog.released = [];
      if ((released ?? 0) > 0) {
        devlog('pipeline.released', { count: released });
      }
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
  };
  const pipeline = createPipeline(pipelineOptions);
  // The send pipeline's rule, applied to text written elsewhere on the
  // page (first-party writes, card editors).
  const writeCheck = async (
    urgency: ScanUrgency,
  ): Promise<WriteCheckOptions> => {
    // Waits for the module like a send does; a load failure rejects.
    const runtime = await detection.ready();
    return {
      scan: async (text) => {
        const found = await detectWithCarry(
          text,
          () => runtime.scan(text, urgency),
          !isJudged(text),
        );
        // A prompt the user sent with values as written (Review panel).
        const released = releasedFor(text);
        return released === null
          ? found
          : found.filter(
              (value) =>
                !released.has(policyKey(value.type, runtime.normalise(value))),
            );
      },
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
  /**
   * A chat rename (P8.4, owner): the title is checked like any write; when
   * it holds values a send would mask, they are masked into the renamed
   * chat (the one shown, or another of the site: same stand-ins per site)
   * and the net sends the title with the stand-ins. The masked title is
   * checked again; anything left, or any failure, blocks the rename.
   */
  const renameVerdict = async (
    texts: readonly string[],
    rename: string,
  ): Promise<VerifierResult> => {
    const [title] = texts;
    const blocked: VerifierResult = {
      block: true,
      possible: 0,
      items: [],
      hashes: [],
    };
    if (texts.length !== 1 || title === undefined) return blocked;
    if (!isSiteConversationId(adapter.id, rename)) return blocked;
    const conversationId = activeConversationId(adapter.id, rename);
    const shown = (): boolean => session.conversationId() === conversationId;
    // Stand-ins issued by this rename, and ones the title shows already
    // (the site's title, which a rename box starts from).
    const issuedHere: string[] = [];
    const isIssued = (value: string): boolean =>
      session.isIssued(value) ||
      titleRestorer?.isKnown(value) === true ||
      issuedHere.some((s) => s.toLowerCase() === value.toLowerCase());
    const options = async (): Promise<WriteCheckOptions> => ({
      ...(await writeCheck('write')),
      needsMasking: (found) =>
        needsMasking(found, current.entityTypes, isIssued, (kept) =>
          maskedBefore(kept, shown() ? session.issued() : []),
        ),
    });
    const first = await checkUserTexts([title], await options());
    if (!first.block) {
      return {
        block: false,
        possible: first.possible,
        items: first.items,
        hashes: [],
      };
    }
    const masker = createPipeline({
      ...pipelineOptions,
      // A rename masks what it must; no panel, nothing sent as written.
      review: undefined,
      released: undefined,
      masked: undefined,
      mask: async (items, issue) => {
        const standIns = await session.maskIn(conversationId, items, issue);
        issuedHere.push(...standIns.map((s) => s.value));
        // Another chat's values: the net learns them so the stand-in title
        // passes tier 1 and the real values stay blocked elsewhere.
        if (!shown()) net.learn(learnedMappings(items, standIns));
        return standIns;
      },
      isIssued,
      issued: () => (shown() ? session.issued() : []),
      report: ({ masked }) => {
        devlog('rename.masked', { count: masked });
      },
    });
    // Masking into a chat (the vault, the model) has its own bound: a
    // rename that cannot be masked in time is blocked, never sent as typed.
    let masked: string;
    try {
      const done = await withinTime(
        masker.transform(title),
        RENAME_MASK_TIMEOUT_MS,
      );
      if (done === null) {
        devlog('rename.blocked', { reason: 'timeout' });
        return blocked;
      }
      masked = done;
    } catch (error) {
      devlog('rename.blocked', { reason: 'transform-failed', error });
      return blocked;
    }
    const second = await checkUserTexts([masked], await options());
    if (masked === title || second.block) {
      devlog('write-check.blocked', {
        category: 'write',
        kinds: first.items.map((item) =>
          item.subtype === null ? item.type : `${item.type}/${item.subtype}`,
        ),
      });
      return {
        ...blocked,
        items: first.items,
        hashes: await hashesOf(first.values),
      };
    }
    if (import.meta.env.DEV) assistHooks.renamed?.(masked);
    return {
      block: false,
      possible: second.possible,
      items: [],
      hashes: [],
      title: masked,
    };
  };
  net.setVerifier(async (texts, category, rename) => {
    if (rename !== undefined) return renameVerdict(texts, rename);
    // A message request's check runs at a Send's priority.
    const result = await checkUserTexts(
      texts,
      await writeCheck(category === 'message' ? 'message' : 'write'),
    );
    // An upload's details (the file's name, sent before the file): when
    // every blocking value is in the name of a file just added, the
    // user's choice in its warning decides (upload guard, 1.0.2).
    if (result.block && category !== 'message') {
      const covered = uploads.namesCover(
        result.values.map((value) => value.value),
      );
      if (covered !== null && (await covered)) {
        devlog('write-check.file-name', { category });
        return {
          block: false,
          possible: result.possible,
          items: [],
          hashes: [],
        };
      }
    }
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
  // The sites' Copy buttons copy real values of this chat (P9.2).
  const copies = startCopyRestore(session.source, ctx.signal);
  net.setCopier((plain, html) => copies.write(plain, html));
  // Tells the user when a write was stopped, and warns while they type a
  // value into a card editor (read only).
  startWriteNotices({
    adapter,
    net,
    createLayer: (onDismiss) => {
      const layer = createNoticeLayer({
        onDismiss,
        pageAnchor: () => {
          const editor = adapter.getMainComposer()?.getEditor() ?? null;
          return editor?.closest('form') ?? editor;
        },
      });
      // Notices switched off in settings: writes are still stopped, quietly.
      return {
        ...layer,
        show: (key, content, placement, announce, tone) => {
          if (current.notices) {
            layer.show(key, content, placement, announce, tone);
          } else {
            layer.hide(key);
          }
        },
      };
    },
    scanCard: async (text) =>
      (await checkUserTexts([text], await writeCheck('write'))).items,
    scanTyped: async (text) =>
      hashesOf(
        (await checkUserTexts([text], await writeCheck('write'))).values,
      ),
    signal: ctx.signal,
    now: () => performance.now(),
  });
  /**
   * The values detected in each composer's draft (typed, not sent; memory
   * only, as net forms): the net stops the site's background writes
   * (telemetry, which gets no full check) that carry them. `run` tells the
   * latest analysis of an editor from older ones still finishing.
   */
  const draftValues = new Map<
    Element,
    { run: number; forms: readonly string[] }
  >();
  let draftRun = 0;
  const publishDrafts = (): void => {
    const forms = new Set<string>();
    for (const [editor, entry] of draftValues) {
      if (!editor.isConnected) {
        draftValues.delete(editor);
        continue;
      }
      for (const form of entry.forms) forms.add(form);
    }
    net.setDraft([...forms]);
  };
  /** What the send now finishing did, for the privacy log. */
  const pendingLog: { masked: readonly MaskedEntry[]; released: EntityType[] } =
    {
      masked: [],
      released: [],
    };
  /**
   * A privacy-log row (P10.2): types, counts, stand-ins (what the AI saw)
   * and the risk's category names; never a real value. Best effort: a log
   * that cannot be written never blocks anything.
   */
  const logEvent = (
    action: LogAction,
    types: readonly EntityType[],
    standIns: readonly string[],
    risk?: RiskResult,
  ): void => {
    const counts: Partial<Record<EntityType, number>> = {};
    for (const type of types) counts[type] = (counts[type] ?? 0) + 1;
    const entry: LogEntry = {
      timestamp: Date.now(),
      site: adapter.id,
      conversationId: session.conversationId(),
      action,
      counts,
      standIns: [...new Set(standIns)].slice(0, MAX_LOG_STAND_INS),
      riskLevel: risk?.level ?? null,
      riskClues: [...(risk?.clues ?? [])],
      profile: current.profile.id,
    };
    void messenger.send('log.add', entry);
  };
  /**
   * A reply's restores: one entry per type, counting distinct values (the
   * log merges them by chat, type and day).
   */
  const logRestores = (found: readonly Replacement[]): void => {
    for (const group of restoredGroups(found)) {
      logEvent(
        'restored',
        group.standIns.map(() => group.type),
        group.standIns,
      );
    }
  };
  /** Each value's type policy (FB-1), from the settings in force. */
  const modeOf = (found: Detection): TypePolicyMode =>
    policyModeOf({ typePolicies: current.policies }, found.type, found.subtype);
  /** The tab's in-page layer (status mark, Review panel). */
  const ui = startInPageUi({
    adapter,
    site,
    siteName: SITE_NAMES[site],
    signal: ctx.signal,
    tooltips: () => current.restoreTooltips,
    profileName: () => current.profile.name,
    urlOf: (path) => browser.runtime.getURL(path as '/'),
    conceptLabel: (id) =>
      concepts.current().find((concept) => concept.id === id)?.label,
    save: async (rules) => {
      // Rules the panel saves belong to the active work profile (FB-1.3),
      // so a never-mask choice in one profile never weakens another.
      for (const rule of rules) {
        await policies.save({
          ...rule,
          match: rule.match ?? 'word',
          profile: current.profile.id,
        });
      }
    },
    check: (row, standIn) => {
      const runtime = detection.current();
      if (runtime === null) return { errors: ['invalid-format'], warnings: [] };
      const result = runtime.checkOwnStandIn(row.item, standIn);
      const taken = new Set<string>();
      for (const value of session.issued()) {
        if (compactForm(value.real) !== compactForm(row.item.value)) {
          taken.add(compactForm(value.real));
          taken.add(compactForm(value.standIn));
        }
      }
      for (const rule of policies.current()?.all() ?? []) {
        if (
          rule.type === row.item.type &&
          rule.normalised === row.item.normalised
        ) {
          continue;
        }
        taken.add(compactForm(rule.value));
        if (rule.standIn !== null) taken.add(compactForm(rule.standIn));
      }
      const errors: StandInProblem[] = [...result.errors];
      if (taken.has(compactForm(standIn)) && !errors.includes('collides')) {
        errors.push('collides');
      }
      return { errors, warnings: result.warnings };
    },
  });
  // Files the user adds to the chat (upload guard, 1.0.2): read and
  // checked on the device, with a warning; the net lets an upload go only
  // for files confirmed here.
  const uploads = startUploadGuard({
    doc: document,
    signal: ctx.signal,
    identify: (bytes) => net.identify(bytes),
    inflate: platformInflate,
    scan: async (text) => {
      const check = await writeCheck('write');
      return countItems((await check.scan(text)).filter(check.needsMasking));
    },
    warn: (text) => ui.uploadWarning(text),
    log: (found) => {
      logEvent(
        'uploaded',
        found.flatMap((item) =>
          Array.from({ length: item.count }, () => item.type),
        ),
        [],
      );
    },
    conversation: () => session.conversationId(),
    now: () => Date.now(),
    setTimer: (handler, ms) => {
      setTimeout(handler, ms);
    },
  });
  net.setUploadJudge((files) => uploads.judge(files));
  /** True while the user paused PromptVeil for this site. */
  let pausedNow = false;
  let pauseTimer: ReturnType<typeof setTimeout> | null = null;
  const applyPause = (from: PipelineSettings): void => {
    if (pauseTimer !== null) clearTimeout(pauseTimer);
    pauseTimer = null;
    const paused = isPausedFor(from, site, Date.now());
    // A pause with an end: checked again when it ends.
    const ends = paused ? pauseEndsFor(from, site, Date.now()) : null;
    if (ends !== null) {
      pauseTimer = setTimeout(
        () => {
          applyPause(current);
        },
        Math.min(ends - Date.now() + 50, 2 ** 31 - 1),
      );
    }
    if (paused === pausedNow) return;
    pausedNow = paused;
    net.setPaused(paused);
    ui.paused(paused);
  };
  void settings.ready().then((loaded) => {
    applyPause(loaded);
  });
  settings.subscribe((next) => {
    applyPause(next);
  });
  net.onReady(() => {
    if (pausedNow) net.setPaused(true);
  });
  /**
   * What the net lets through, from the user's rules and per-type policies
   * (FB-1), replacing the last set: never-mask values, and values masked in
   * this page whose type is off or not on its 'only' list; and the email
   * policy for tier 1. Recomputed whenever the rules, the settings or the
   * page's mappings change, so the net and the pipeline never disagree.
   */
  const refreshProtection = (): void => {
    const index = policies.current();
    if (index === null || !net.isReady()) return;
    const forms = index
      .never()
      .flatMap((rule) => [
        compactForm(rule.value),
        ...netForms(rule.type, rule.value, rule.normalised),
      ]);
    for (const mapping of net.knownMappings()) {
      if (mapping.entity === undefined || mapping.normalised === undefined) {
        continue;
      }
      const mode = policyModeOf(
        { typePolicies: current.policies },
        mapping.entity,
        mapping.subtype ?? null,
      );
      if (isLetThrough(mapping.entity, mapping.normalised, mode, index)) {
        forms.push(
          compactForm(mapping.real),
          ...netForms(mapping.entity, mapping.real, mapping.normalised),
        );
      }
    }
    net.allow(forms);
    // Always-mask custom terms of the active profile: stopped in every
    // request, masked before or not (F6); a term used up by a type policy
    // of 'off' still counts (the user listed it to be masked).
    net.setTerms(
      index
        .terms('always_mask')
        .flatMap((rule) => netForms(rule.type, rule.value, rule.normalised)),
    );
    const emailMode = policyModeOf(
      { typePolicies: current.policies },
      'EMAIL',
      null,
    );
    net.setEmailPolicy(
      emailMode === 'off' ? 'off' : emailMode === 'only' ? 'only' : 'all',
      index
        .always()
        .filter((rule) => rule.type === 'EMAIL')
        .map((rule) => compactForm(rule.value)),
    );
  };
  policies.subscribe(refreshProtection);
  settings.subscribe(refreshProtection);
  net.onReady(refreshProtection);
  net.onReport((report) => {
    if (report.event === 'net.blocked') {
      ui.requestBlocked();
      // Types of the values it carried, where the net names them.
      logEvent(
        'blocked',
        report.forms.flatMap((form) => {
          const owner = net.valueOfForm(form);
          return owner === null ? [] : [owner.type];
        }),
        [],
      );
    }
  });
  /**
   * Mask selected text (U9): the selection in the composer is masked now
   * (every occurrence of it in the prompt, as a custom term), written back
   * into the composer, and "Always mask this" is offered. Any failure
   * leaves the prompt as it was.
   */
  const maskSelection = async (): Promise<void> => {
    if (pausedNow) return;
    const composer = adapter.getMainComposer();
    const editor = composer?.getEditor() ?? null;
    const selection = document.getSelection();
    if (composer === null || editor === null || selection === null) return;
    if (
      selection.rangeCount === 0 ||
      !editor.contains(selection.getRangeAt(0).commonAncestorContainer)
    ) {
      return;
    }
    const chosen = selection.toString().trim();
    if (chosen === '' || chosen.length > 200) return;
    const prompt = composer.readPrompt();
    const term: ValuePolicy = {
      id: 'selection',
      list: 'always_mask',
      type: 'CUSTOM',
      subtype: null,
      value: chosen,
      normalised: chosen.normalize('NFC'),
      scope: 'everywhere',
      profile: null,
      standIn: null,
      match: 'case',
      createdAt: 0,
    };
    const manual = withTerms(prompt, [], [term], []).map((found) => ({
      ...found,
      source: 'manual' as const,
    }));
    if (manual.length === 0) return;
    const masker = createPipeline({
      ...pipelineOptions,
      detect: () => Promise.resolve(manual),
      siteNames: undefined,
      review: undefined,
      released: undefined,
      masked: undefined,
      report: undefined,
    });
    let standIn: string;
    try {
      const masked = await masker.transform(prompt);
      if (composer.readPrompt() !== prompt) return;
      await composer.writePrompt(masked);
      standIn =
        session.issued().find((value) => value.real === manual[0]?.value)
          ?.standIn ?? '';
    } catch (error) {
      devlog('transform.failed', { error });
      return;
    }
    logEvent('masked', ['CUSTOM'], standIn === '' ? [] : [standIn]);
    ui.offerAlways(standIn, async () => {
      const profile = current.profile.id;
      await policies.save({
        list: 'always_mask',
        type: 'CUSTOM',
        subtype: null,
        value: chosen,
        normalised: chosen.normalize('NFC'),
        scope: 'everywhere',
        standIn: null,
        match: 'word',
        profile,
      });
    });
  };
  // Alt+Shift+M in a composer.
  window.addEventListener(
    'keydown',
    (event) => {
      if (
        !event.isTrusted ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.code !== 'KeyM' ||
        adapter.composerFor(event.target) === null
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void maskSelection();
    },
    { capture: true, signal: ctx.signal },
  );
  // The context menu's "Mask with PromptVeil" (the service worker asks).
  browser.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== browser.runtime.id || sender.tab !== undefined) {
      return undefined;
    }
    if (
      typeof message === 'object' &&
      message !== null &&
      (message as Record<string, unknown>).promptveilMaskSelection === true
    ) {
      void maskSelection();
    }
    return undefined;
  });
  // The popup asks this tab how it is doing (the extension's pages only).
  browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== browser.runtime.id || sender.tab !== undefined) {
      return undefined;
    }
    if (!isPopupQuestion(message)) return undefined;
    const state = ui.state();
    const answer: PopupState = {
      site,
      paused: pausedNow,
      working: state.working && net.isReady(),
      lastSend: state.lastSend === null ? null : [...state.lastSend],
      protectedValues: carry.values().length,
      blockedRequests: state.blockedRequests,
    };
    respond(answer);
    return undefined;
  });
  const crossChat = createCrossChatRestore(session);
  startInstance({
    adapter,
    // "Review every send" (settings mode 'review', off by default).
    transform: async (text, request) => {
      const sent = await pipeline.transform(text, {
        ...request,
        reviewIfMasked: current.reviewEverySend,
        // Review off: possible values are masked without asking.
        reviewPossible: !current.reviewOff,
      });
      judged.set(promptKey(sent), performance.now() + RELEASE_MS);
      return sent;
    },
    isPaused: () => pausedNow,
    onStatus: (status) => {
      ui.status(status);
      if (status.kind === 'cancelled') logEvent('cancelled', [], []);
      if (status.kind === 'blocked') {
        // A send stopped for a topic the user blocks (FB-1.4) is logged as
        // one; no text of it is.
        logEvent(
          'blocked',
          status.reason === 'concept-blocked' ? ['CONCEPT'] : [],
          [],
        );
      }
    },
    onInterceptor: (interceptor) => {
      ui.useInterceptor(interceptor);
    },
    onStopped: () => {
      ui.stopped();
      policies.dispose();
      concepts.dispose();
    },
    onRestorer: (restored) => {
      ui.useRestored(restored, session.source);
    },
    source: session.source,
    session: vaultLifecycle(session, browser.runtime),
    // Stand-ins of the site's other chats (the AI's memory), restore only.
    onReplySettled: (text) => {
      crossChat(text);
      // The privacy log: the values this reply showed real, by type.
      const found = createRestoreMatcher(session.source.mappings()).find(text);
      if (found.length === 0) return;
      logRestores(found);
    },
    titles: {
      lookup: (texts) => session.lookupTitles(texts),
      ready: (restorer) => {
        titleRestorer = restorer;
        // The rename box opens with the real title (P9.2).
        startRenameBox(adapter, (text) => restorer.restore(text), ctx.signal);
      },
    },
    net,
    isContextValid: isExtensionContextValid,
    signal: ctx.signal,
    draft: {
      prepare: async (text, editor) => {
        draftRun += 1;
        const run = draftRun;
        const earlier = draftValues.get(editor)?.forms ?? [];
        draftValues.set(editor, { run, forms: earlier });
        const runtime = await detection.ready();
        // Rule findings (emails, phones, IDs, …) reach the net at once; the
        // model's (names, organisations, addresses) when its batch answers,
        // with the full analysis below replacing this set.
        const rules = policies.current();
        const ruledFound =
          rules === null
            ? await runtime.rules(text)
            : withTerms(
                text,
                await runtime.rules(text),
                rules.terms('always_mask'),
                rules.terms('never_mask'),
              );
        const ruled = (
          rules === null
            ? ruledFound
            : applyPolicies(
                ruledFound,
                rules,
                (value) => runtime.normalise(value),
                modeOf,
              ).detections
        ).filter((found) =>
          needsMasking(found, current.entityTypes, (value) =>
            session.isIssued(value),
          ),
        );
        if (ruled.length > 0 && draftValues.get(editor)?.run === run) {
          draftValues.set(editor, {
            run,
            forms: [
              ...earlier,
              ...ruled.flatMap((found) =>
                netForms(found.type, found.value, runtime.normalise(found)),
              ),
            ],
          });
          publishDrafts();
        }
        await runtime.prepare(text);
        // A sentence about a concept the user blocks (FB-1.4): its forms
        // reach the net at once; a Send of this draft will be stopped.
        const inForce = concepts.current();
        if (inForce.length > 0) {
          const about = await runtime.concepts(
            text,
            inForce,
            CONCEPT_THRESHOLD,
            session.issued().map((value) => value.standIn),
          );
          if (about.blocked.length > 0) {
            if (draftValues.get(editor)?.run !== run) return;
            draftValues.set(editor, {
              run,
              forms: [
                ...(draftValues.get(editor)?.forms ?? []),
                ...about.blocked.flatMap((hit) =>
                  netForms('CONCEPT', hit.text, hit.normalised),
                ),
              ],
            });
            publishDrafts();
            return;
          }
        }
        // The vault lookup a Send of this draft needs, done ahead.
        await pipeline.prepare(text, (items) => {
          // A newer analysis of this editor, or a clear, came first.
          if (draftValues.get(editor)?.run !== run) return;
          draftValues.set(editor, {
            run,
            forms: items.flatMap((item) =>
              netForms(item.type, item.value, item.normalised),
            ),
          });
          publishDrafts();
        });
      },
      emptied: (editor) => {
        if (draftValues.delete(editor)) publishDrafts();
      },
      clear: () => {
        detection.current()?.clear();
        carry.clear();
        draftValues.clear();
        net.setDraft([]);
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
    // Start-up behaviour 'on-open': the model loads as the chat opens.
    void settings.ready().then((loaded) => {
      if (loaded.startup === 'on-open') ner.warm();
    });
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
