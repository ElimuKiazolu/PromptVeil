/**
 * Gemini request bodies in the shape of the owner's capture (26 Dec 2026):
 * sends on executeGraphqlStream (a WebChannel form whose req<N>___data__
 * JSON holds variablesJson, a JSON string with input.request.query.text),
 * the other traffic on that path (the first POST carries the page's
 * Authorization header in a form field), and the rename on executeQuery.
 * Every token is made up here from fixed labels; nothing is a real value.
 */

/** A made-up hex token of `length` from a label (not random, not secret). */
export function madeUpHex(label: string, length: number): string {
  let out = '';
  let state = 0x9e3779b1;
  for (const char of label)
    state = Math.imul(state ^ char.charCodeAt(0), 0x85ebca6b);
  while (out.length < length) {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) >>> 0;
    out += state.toString(16).padStart(8, '0');
  }
  return out.slice(0, length);
}

/** The variablesJson object of a send (the request beside the prompt). */
export function sendVariables(prompt: string): Record<string, unknown> {
  return {
    input: {
      request: {
        query: { text: prompt, isZeroStatePrompt: false },
        clientTurnId: madeUpHex('turn', 83),
        botguardResponse: madeUpHex('botguard', 120),
        botguardSalt: madeUpHex('salt', 32),
        identifiers: {},
        clientCapabilities: ['CANVAS', 'IMAGE_GENERATION', 'DEEP_RESEARCH'],
        deviceContext: { platform: 'WEB', screenClass: 'LARGE' },
        interfaceLocale: 'en-GB',
        memoryOptions: { enabled: true },
        requestedModeId: 'default',
        requestedModeCategory: 'STANDARD',
        requestedThinkingLevel: 'AUTO',
        smartModelSelectionEnabled: true,
        uiProperties: { theme: 'light', experiment: 'Search Grounding Arm' },
        disableQuiz: false,
      },
    },
  };
}

/** One WebChannel message: {start: {…, variablesJson}}. */
export function sendMessage(prompt: string): string {
  return JSON.stringify({
    start: {
      subscriptionId: 'S1',
      persistedQueryId: madeUpHex('persisted', 46),
      operationName: madeUpHex('operation', 44),
      variablesJson: JSON.stringify(sendVariables(prompt)),
    },
  });
}

/**
 * A WebChannel form of messages: count, ofs, then req<N>___data__ numbered
 * within the request from `first` (0 as captured; another index to test
 * that paths ignore it).
 */
export function channelForm(
  messages: readonly string[],
  ofs = 1,
  first = 0,
): string {
  const form = new URLSearchParams({
    count: messages.length.toString(),
    ofs: ofs.toString(),
  });
  messages.forEach((data, index) => {
    form.set(`req${(first + index).toString()}___data__`, data);
  });
  return form.toString();
}

/** A send's body. */
export const sendBody = (prompt: string): string =>
  channelForm([sendMessage(prompt)]);

/** The Authorization header as the first POST carries it (made up). */
export const AUTH_HEADER = `Authorization: SAPISIDHASH 1766750000_${madeUpHex('sapisid', 40)} SAPISID1PHASH 1766750000_${madeUpHex('sapisid1p', 40)} SAPISID3PHASH 1766750000_${madeUpHex('sapisid3p', 40)}`;

/** The first POST on the path: headers in a form field, no message. */
export const authBody = (): string =>
  new URLSearchParams({
    count: '1',
    ofs: '0',
    headers: AUTH_HEADER,
    req0___data__: JSON.stringify({ subscribe: { subscriptionId: 'S0' } }),
  }).toString();

/** Other traffic on the path: a message that is not a send. */
export const otherBody = (): string =>
  channelForm([
    JSON.stringify({
      start: {
        subscriptionId: 'S2',
        persistedQueryId: madeUpHex('other', 46),
        operationName: madeUpHex('other-op', 44),
        variablesJson: JSON.stringify({
          input: { conversationId: `c_${madeUpHex('conv', 16)}` },
        }),
      },
    }),
  ]);

/** The rename body: {querySignature, variables: {conversationId, title}}. */
export const renameBody = (conversation: string, title: string): string =>
  JSON.stringify({
    querySignature: madeUpHex('rename', 46),
    variables: { conversationId: `c_${conversation}`, title },
  });
