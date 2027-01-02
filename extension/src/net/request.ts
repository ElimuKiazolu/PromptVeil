import type {
  NetEndpoint,
  SiteNetRules,
  WriteSurface,
} from '@/src/adapters/types.ts';
import { collectJsonStrings, parseJsonText } from '@/src/core/net/checks.ts';
import {
  decodeFormBody,
  isUnderPath,
  percentDecoded,
  type DecodedForm,
  type PercentDecoded,
} from '@/src/core/net/form-body.ts';
import {
  jsonStringFields,
  selectPromptFields,
  type PromptCandidate,
  type PromptFieldBy,
} from '@/src/core/net/prompt-field.ts';
import { unescapeText } from '@/src/core/net/unescape.ts';
import {
  freeTextStrings,
  isFreeText,
  isTokenShaped,
  keyNames,
} from '@/src/core/net/user-text.ts';
import type { BodyContent, UploadPart } from './body.ts';

/** An outgoing request as the net sees it. */
export interface DescribedRequest {
  /** Null when the URL could not be parsed. */
  url: URL | null;
  /** Upper case. */
  method: string;
  body: BodyContent;
  /**
   * A synchronous XHR (open with async false): it cannot wait for the full
   * check. False for every other request.
   */
  synchronous?: boolean;
  /** The body's parts that could carry a file (upload guard). */
  parts?: readonly UploadPart[];
}

/** A write to the site itself and the text in it the user may have typed. */
export interface WriteDescription {
  /**
   * A known surface, 'background' for the site's own background writes, or
   * 'write' for any other first-party write.
   */
  readonly surface: WriteSurface | 'background' | 'write';
  /** On the adapter's skip list: no user text by evidence. */
  readonly skipped: boolean;
  /**
   * The user's text, with the site's escaping undone (markdown backslash
   * escapes, HTML references, Unicode spaces, zero-width characters,
   * full-width forms), each text once.
   */
  readonly user: readonly string[];
  /**
   * The part of `user` the full check reads (the detector with NER). The
   * same as `user` unless the endpoint names the fields that hold the
   * user's text (`NetEndpoint.fullCheckPaths`); the rest still gets the
   * synchronous checks.
   */
  readonly full: readonly string[];
  /** Key names of the body for the dev log (no values). */
  readonly fields: readonly string[];
  /** The body was JSON. */
  readonly json: boolean;
  /**
   * A text body that looks URL-encoded but whose escapes do not decode to
   * text: the net cannot know what the server reads, so it blocks.
   */
  readonly unreadable: boolean;
  /**
   * For an endpoint whose prompt field identifies itself: where the prompt
   * was found and how (path "-" when none was), and the path of the text
   * the tab sent last (null when it is not in the request). Null otherwise.
   */
  readonly promptField: {
    readonly path: string;
    readonly by: PromptFieldBy;
    readonly latest: string | null;
  } | null;
}

/** What the net knows to find a message request's prompt field. */
export interface PromptKnowledge {
  /** True for a text this tab sent (keyed hash). */
  readonly isPrompt: (text: string) => boolean;
  /** True for the text this tab sent last. */
  readonly isLatest: (text: string) => boolean;
  /** The path learned from the text sent last. */
  readonly learned: string | null;
}

export interface RequestTexts {
  /** All text the request carries: URL parts, body text and JSON strings. */
  readonly all: readonly string[];
  /** Set for a first-party write; null for any other request. */
  readonly write: WriteDescription | null;
}

/** Decodes %XX sequences byte by byte; never throws on malformed input. */
function percentDecode(text: string): string {
  return text.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function urlTexts(url: URL): string[] {
  const out = [url.href, percentDecode(url.pathname), percentDecode(url.hash)];
  if (url.username) out.push(percentDecode(url.username));
  for (const [key, value] of url.searchParams) out.push(key, value);
  return out;
}

export function parseRequestUrl(raw: string, base: string): URL | null {
  return URL.canParse(raw, base) ? new URL(raw, base) : null;
}

/** A path segment printed as is: a lower-case word, or a version (v1). */
const LOGGED_SEGMENT = /^(?:[a-z][a-z_-]{0,31}|v\d{1,2})$/;

/** The path for the dev log, every segment that is not a plain word as :id. */
export function loggedPath(url: URL): string {
  return url.pathname
    .split('/')
    .map((segment) =>
      segment === '' || LOGGED_SEGMENT.test(segment) ? segment : ':id',
    )
    .join('/');
}

/**
 * What a request to an endpoint whose path carries other traffic is: a
 * message (`formFields` finds the prompt), a background write (a readable
 * form it does not recognise, or no body at all: nothing to read, and
 * tier 2 still compares its URL), or unreadable (a message's nested JSON
 * that does not parse, or a body that is not one readable form).
 */
function otherTraffic(
  request: DescribedRequest,
  forms: readonly (DecodedForm | null)[],
  endpoint: NetEndpoint,
): 'message' | 'background' | 'unreadable' | 'unreadable-body' {
  const { body } = request;
  if (body.skipped === null && body.texts.every((text) => text === '')) {
    return 'background';
  }
  const [form = null] = forms;
  if (request.body.skipped !== null || forms.length !== 1 || form === null) {
    return 'unreadable-body';
  }
  if (endpoint.otherTraffic?.unreadable(form.fields) === true) {
    return 'unreadable';
  }
  const prompt = endpoint.formFields?.(form.fields) ?? null;
  return prompt === null || prompt.length === 0 ? 'background' : 'message';
}

/** The user's text in a first-party write. */
function describeWrite(
  request: DescribedRequest,
  url: URL,
  parsed: readonly unknown[],
  forms: readonly (DecodedForm | null)[],
  decoded: readonly PercentDecoded[],
  rules: SiteNetRules,
  prompts: PromptKnowledge | null,
): WriteDescription {
  const { method } = request;
  const matched = rules.endpoints.find((e) => e.matches(url, method));
  const traffic =
    matched?.otherTraffic === undefined
      ? null
      : otherTraffic(request, forms, matched);
  // On a path that also carries other traffic, only a recognised message
  // is the endpoint's; the rest is a background write.
  const endpoint = traffic === 'background' ? undefined : matched;
  const background = endpoint
    ? undefined
    : rules.background.find((entry) => entry.matches(url, method));
  const surface =
    traffic === 'background' || traffic === 'unreadable-body'
      ? 'background'
      : (endpoint?.surface ?? (background ? 'background' : 'write'));
  // Skipped writes and tier-2 background writes give the user-text checks
  // nothing; tier 2 still compares every text of the request.
  const skipped =
    traffic === 'background' ||
    rules.skip.some((entry) => entry.matches(url, method)) ||
    background?.checks === 'tier2';
  const raw: string[] = [];
  /** What the full check reads when an endpoint narrows it. */
  const fullRaw: string[] = [];
  const narrowed = { by: false };
  const fields: string[] = [];
  let json = false;
  const flags = {
    unreadable: traffic === 'unreadable' || traffic === 'unreadable-body',
  };
  /** Picks a self-identifying endpoint's prompt fields (prompt-field.ts). */
  const choosePrompt = (
    candidates: readonly PromptCandidate[],
    configured: readonly string[] | null,
  ): void => {
    const selection = selectPromptFields(candidates, {
      isPrompt: prompts?.isPrompt ?? (() => false),
      isLatest: prompts?.isLatest ?? (() => false),
      learned: prompts?.learned ?? null,
      configured,
    });
    prompt.field ??= {
      path: selection.path ?? '-',
      by: selection.by,
      latest: selection.latest,
    };
    const chosen = selection.fields.map((field) => field.text);
    raw.push(...chosen);
    fullRaw.push(...chosen);
    narrowed.by = true;
  };
  const prompt: { field: WriteDescription['promptField'] } = { field: null };

  for (const [key, value] of url.searchParams) {
    if (isFreeText(key, value)) raw.push(value);
  }
  request.body.texts.forEach((text, index) => {
    const body = parsed[index];
    const form = forms[index] ?? null;
    if (form !== null) {
      // A form sent as text: the endpoint's fields, else the free-text
      // selection over every decoded text and JSON value.
      const selected = endpoint?.formFields?.(form.fields) ?? null;
      if (selected !== null && endpoint?.selfIdentify === true) {
        // Only the prompt gets tier 1 and the full check; every other
        // string (tokens, IDs, labels, earlier turns) gets tier 2 only.
        choosePrompt(selected, endpoint.fullCheckPaths ?? null);
        for (const field of form.fields) {
          if (field.kind === 'value') fields.push(field.path);
        }
        return;
      }
      if (selected !== null) {
        raw.push(...selected.map((field) => field.text));
        const paths = endpoint?.fullCheckPaths ?? null;
        if (paths !== null) {
          narrowed.by = true;
          fullRaw.push(
            ...selected
              .filter((field) =>
                paths.some((path) => isUnderPath(field.path, path)),
              )
              .map((field) => field.text),
          );
        }
      }
      for (const field of form.fields) {
        if (
          (field.kind === 'value' || field.kind === 'protobuf') &&
          isFreeText(field.kind === 'value' ? field.path : null, field.text)
        ) {
          raw.push(field.text);
        }
        if (field.kind === 'value') fields.push(field.path);
      }
      for (const value of form.json) raw.push(...freeTextStrings(value));
    } else if (body !== undefined && endpoint?.selfIdentify === true) {
      json = true;
      // A JSON message body: only the prompt (and the configured paths,
      // e.g. attachment text) gets tier 1 and the full check; tool
      // definitions, settings and IDs get tier 2 only.
      choosePrompt(jsonStringFields(body), endpoint.fullCheckPaths ?? null);
      fields.push(...keyNames(body, endpoint.loggedObjects));
    } else if (body !== undefined) {
      json = true;
      // The adapter's fields always count; the free-text selection also
      // reads the rest of the body, so a field the site adds is not missed.
      raw.push(...(endpoint?.userTexts(body) ?? []));
      raw.push(...freeTextStrings(body));
      fields.push(...keyNames(body, endpoint?.loggedObjects));
    } else if (request.body.form) {
      // Keys and values of form bodies, and the encoded form.
      if (isFreeText(null, text)) raw.push(text);
    } else {
      // Plain text bodies are text, unless they are a single token; one
      // that looks URL-encoded is also read decoded.
      const plain = decoded[index] ?? null;
      if (plain?.kind === 'unreadable') flags.unreadable = true;
      else if (plain?.kind === 'text' && !isTokenShaped(plain.text)) {
        raw.push(plain.text);
      }
      if (!isTokenShaped(text)) raw.push(text);
    }
  });
  const clean = (texts: readonly string[]): string[] =>
    skipped
      ? []
      : [...new Set(texts.map((text) => unescapeText(text).text))].filter(
          (text) => text.length > 0,
        );
  const user = clean(raw);
  return {
    surface,
    skipped,
    user,
    full: narrowed.by ? clean(fullRaw) : user,
    fields,
    json,
    unreadable: flags.unreadable && !skipped,
    promptField: skipped ? null : prompt.field,
  };
}

/**
 * All text in the request (URL, raw body, JSON string values), plus the
 * user's text when it is a first-party write.
 */
export function requestTexts(
  request: DescribedRequest,
  rules: SiteNetRules,
  prompts: PromptKnowledge | null = null,
): RequestTexts {
  const all: string[] = request.url ? urlTexts(request.url) : [];
  const parsed: unknown[] = [];
  const forms: (DecodedForm | null)[] = [];
  const decoded: PercentDecoded[] = [];
  const firstParty =
    request.url !== null &&
    rules.isFirstPartyWrite(request.url, request.method);
  for (const text of request.body.texts) {
    all.push(text);
    const json = parseJsonText(text);
    parsed.push(json);
    if (json !== undefined) {
      all.push(...collectJsonStrings(json));
      forms.push(null);
      decoded.push(null);
      continue;
    }
    // A form body sent as a string (Google's sites): its fields, JSON in
    // them, and (first-party writes) base64 protobuf messages in them.
    const form = request.body.form
      ? null
      : decodeFormBody(text, { protobuf: firstParty });
    forms.push(form);
    if (form !== null) all.push(...form.fields.map((field) => field.text));
    // URL-encoded text that is not a form read above: checked decoded too.
    const plain =
      form === null && !request.body.form ? percentDecoded(text) : null;
    decoded.push(plain);
    if (plain?.kind === 'text') all.push(plain.text);
  }
  const write =
    firstParty && request.url !== null
      ? describeWrite(
          request,
          request.url,
          parsed,
          forms,
          decoded,
          rules,
          prompts,
        )
      : null;
  return { all, write };
}
