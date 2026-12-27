/**
 * Drivers for the real sites, built from the owner's snapshots (the same
 * hooks the adapters use, copied here because the harness runs outside the
 * extension's build). Menus are found by their English labels ("Rename");
 * a control that cannot be found is a DriverError (status "error"), never
 * a product failure.
 */
import type { Page } from 'puppeteer-core';
import { SITE_URLS } from './config.ts';
import { sleep, waitFor, within, type LiveBrowser } from './browser.ts';
import type { Budget } from './lib/budget.ts';
import { promptOf, renameTitleOf } from './lib/payloads.ts';
import type { CapturedRequest, SiteId } from './lib/types.ts';

export class DriverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DriverError';
  }
}

interface SiteHooks {
  readonly editor: readonly string[];
  readonly conversation: RegExp;
  /** Title surfaces: elements whose text is a title, and labelled ones. */
  readonly titleText: readonly string[];
  readonly titleAttributes: readonly (readonly [string, string])[];
}

const HOOKS: Readonly<Record<SiteId, SiteHooks>> = {
  chatgpt: {
    editor: [
      'form[data-chatgpt-composer] [contenteditable="true"][role="textbox"]',
      '#prompt-textarea',
    ],
    conversation: /^\/c\/(?!local-)([A-Za-z0-9-]{8,128})/,
    titleText: ['span[data-thread-title]', 'button[data-chat-title-menu]'],
    titleAttributes: [
      ['[data-sidebar-archive-chatgpt-id][aria-label]', 'aria-label'],
      ['a[data-interactive-row-link][aria-label]', 'aria-label'],
    ],
  },
  claude: {
    editor: ['[data-testid="chat-input"]'],
    conversation: /\/chat\/([0-9a-f-]{36})/,
    titleText: [
      'li[data-row] a[data-row-main-button] > span',
      '[data-testid="chat-header"] button[data-action="name"]',
    ],
    titleAttributes: [
      ['li[data-row][data-tip]', 'data-tip'],
      ['li[data-row] button[data-action="row"]', 'aria-label'],
      ['[data-testid="chat-header"] button[data-action="name"]', 'aria-label'],
      ['button[data-testid="chat-title-menu"]', 'aria-label'],
    ],
  },
  gemini: {
    // The redesign of 27 Dec 2026 (Lexical), then the 6 Dec layout (Quill).
    editor: [
      'form [data-test-id="prompt-input"][contenteditable="true"]',
      'rich-textarea .ql-editor[contenteditable="true"]',
    ],
    conversation: /\/app\/([0-9a-f]{8,64})/,
    titleText: [
      'bard-sidenav div[data-test-id="conversation"] span[data-test-id="conversation-title"] > bdi',
      'side-navigation-v2 div[data-test-id="conversation"] span[data-test-id="conversation-title"] > bdi',
    ],
    titleAttributes: [
      [
        'bard-sidenav div[data-test-id="conversation"] button[data-test-id="actions-menu-button"]',
        'aria-label',
      ],
      [
        'side-navigation-v2 div[data-test-id="conversation"] button[data-test-id="actions-menu-button"]',
        'aria-label',
      ],
    ],
  },
};

export interface Sent {
  /** The prompt the site received. */
  readonly prompt: string;
  readonly request: CapturedRequest;
}

export class SiteDriver {
  readonly site: SiteId;
  readonly page: Page;
  private readonly live: LiveBrowser;
  private readonly budget: Budget;

  constructor(live: LiveBrowser, site: SiteId, page: Page, budget: Budget) {
    this.live = live;
    this.site = site;
    this.page = page;
    this.budget = budget;
  }

  static async open(
    live: LiveBrowser,
    site: SiteId,
    budget: Budget,
  ): Promise<SiteDriver> {
    const driver = await SiteDriver.load(live, site, budget);
    await driver.ready();
    return driver;
  }

  /** Opens the site's page without waiting for its composer. */
  static async load(
    live: LiveBrowser,
    site: SiteId,
    budget: Budget,
  ): Promise<SiteDriver> {
    const page = await live.open(SITE_URLS[site]);
    return new SiteDriver(live, site, page, budget);
  }

  /** Waits for the composer (signed in, page usable). */
  async ready(): Promise<void> {
    await this.editor();
  }

  private async editor(): Promise<string> {
    return waitFor(
      this.page,
      async () => {
        for (const selector of HOOKS[this.site].editor) {
          if ((await this.page.$(selector)) !== null) return selector;
        }
        return null;
      },
      30_000,
      `the ${this.site} composer`,
    );
  }

  /**
   * A new chat. claude.ai (owner, P8.6: fewer page loads, so fewer
   * Cloudflare checks) uses the page's own New chat link, staying in the
   * page; elsewhere, or when the link is not there, the new-chat page loads.
   */
  async newChat(): Promise<void> {
    if (this.site === 'claude' && (await this.inPage('a[href="/new"]'))) {
      await waitFor(
        this.page,
        () => new URL(this.page.url()).pathname === '/new',
        15_000,
        'the new chat',
      );
    } else {
      await this.page.goto(SITE_URLS[this.site], {
        waitUntil: 'domcontentloaded',
        timeout: 60_000,
      });
    }
    await this.editor();
    await sleep(1_000);
  }

  /**
   * Opens an existing chat: on claude.ai through its sidebar link (no page
   * load) when shown, else by loading its URL.
   */
  async openChat(url: string): Promise<void> {
    const path = new URL(url).pathname;
    if (this.site === 'claude' && (await this.inPage(`a[href="${path}"]`))) {
      await waitFor(
        this.page,
        () => new URL(this.page.url()).pathname === path,
        15_000,
        'the chat',
      );
    } else {
      await this.page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: 60_000,
      });
    }
    await sleep(3_000);
  }

  /** Clicks the first visible match of `selector`; false when none. */
  private async inPage(selector: string): Promise<boolean> {
    for (const handle of await this.page.$$(selector)) {
      const box = await handle.boundingBox();
      if (box !== null && box.width > 0 && box.height > 0) {
        await handle.click();
        return true;
      }
    }
    return false;
  }

  conversationId(): string | null {
    const url = new URL(this.page.url());
    return HOOKS[this.site].conversation.exec(url.pathname)?.[1] ?? null;
  }

  private async selectAll(): Promise<void> {
    await this.page.keyboard.down('Control');
    await this.page.keyboard.press('KeyA');
    await this.page.keyboard.up('Control');
  }

  /** Types into the composer without sending (replacing its text). */
  async type(text: string): Promise<void> {
    const selector = await this.editor();
    await this.page.click(selector);
    await this.selectAll();
    await this.page.keyboard.press('Backspace');
    await this.page.keyboard.type(text, { delay: 8 });
  }

  /** The text of the composer as shown. */
  async composerText(): Promise<string> {
    const selector = await this.editor();
    return this.page.$eval(selector, (el) => el.textContent);
  }

  /** The message request sent after `mark`, waited for. */
  async messageAfter(mark: number, timeout = 45_000): Promise<Sent> {
    return waitFor(
      this.page,
      () => {
        for (const request of this.live.requests.slice(mark)) {
          const prompt = promptOf(this.site, request);
          if (prompt !== null) return { prompt, request };
        }
        return null;
      },
      timeout,
      `the ${this.site} message request`,
    );
  }

  /** Waits until a reply after `logMark` settled (the restorer's line). */
  async replySettled(logMark: number, timeout = 120_000): Promise<void> {
    await waitFor(
      this.page,
      () =>
        this.live.log.matching(
          / restore\.leak-check count=\d+$/,
          logMark,
          'page',
        ).length > 0,
      timeout,
      `the ${this.site} reply`,
    );
    if (this.site !== 'gemini') return;
    // Gemini (live 27 Dec 2026): the restorer can settle on the "Thinking"
    // placeholder, and a reload before the turn ends loses it. The turn is
    // done when its section says settled, or (after an edit, where the last
    // section was seen not to reach settled within 60 s) when Stop has been
    // gone for 5 s. Each page call is bounded: one call was seen not to
    // answer for 180 s, so a call that does not answer counts as not done.
    let quietSince: number | null = null;
    await waitFor(
      this.page,
      async () => {
        const state = await within(
          this.page.evaluate(() => {
            const sections = document.querySelectorAll(
              'section[data-test-id="model-response"]',
            );
            const last = sections[sections.length - 1];
            return {
              // The 6 Dec layout has no such section: the restorer decides.
              settled:
                last === undefined ||
                last.getAttribute('data-turn-status') === 'settled',
              stop:
                document.querySelector('[data-test-id="stop-button"]') !== null,
            };
          }),
          5_000,
        ).catch(() => null);
        if (state === null) return null;
        if (state.settled) return true;
        if (state.stop) {
          quietSince = null;
          return null;
        }
        quietSince ??= Date.now();
        return Date.now() - quietSince >= 5_000 ? true : null;
      },
      timeout,
      'the gemini reply to settle',
    );
    await sleep(2_000);
  }

  /** Sends `text` from the composer with Enter; the prompt the site got. */
  async send(text: string): Promise<Sent> {
    this.budget.take(this.site);
    await this.type(text);
    const mark = this.live.requests.length;
    const logMark = this.live.log.mark();
    await this.page.keyboard.press('Enter');
    const sent = await this.messageAfter(mark);
    await this.replySettled(logMark);
    return sent;
  }

  /** The conversation area's text as the user sees it. */
  async screenText(): Promise<string> {
    return this.page.evaluate(
      () => (document.querySelector('main') ?? document.body).textContent,
    );
  }

  /** Every title surface's text and labels on screen. */
  async titles(): Promise<string[]> {
    const hooks = HOOKS[this.site];
    return this.page.evaluate(
      (
        texts: readonly string[],
        attributes: readonly (readonly [string, string])[],
      ) => {
        const out: string[] = [];
        for (const selector of texts) {
          for (const el of document.querySelectorAll(selector)) {
            out.push(el.textContent);
          }
        }
        for (const [selector, name] of attributes) {
          for (const el of document.querySelectorAll(selector)) {
            out.push(el.getAttribute(name) ?? '');
          }
        }
        return out;
      },
      hooks.titleText,
      hooks.titleAttributes,
    );
  }

  /** Clicks the first element matching one of `selectors`. */
  private async clickFirst(
    selectors: readonly string[],
    what: string,
  ): Promise<void> {
    for (const selector of selectors) {
      const handle = await this.page.$(selector);
      if (handle === null) continue;
      await handle.hover().catch(() => undefined);
      await handle.click();
      return;
    }
    throw new DriverError(`${this.site}: ${what} not found`);
  }

  /** Clicks a menu item or button whose text is `label` (English UI). */
  private async clickLabelled(label: RegExp, what: string): Promise<void> {
    const found = await waitFor(
      this.page,
      async () => {
        const items = await this.page.$$(
          '[role="menuitem"], [role="menu"] button, mat-dialog-container button, [role="dialog"] button',
        );
        for (const item of items) {
          // The item's whole text, and each text piece inside it (ChatGPT
          // appends a keyboard-shortcut hint: "Rename" + "R").
          const texts = await item.evaluate((el) => [
            el.textContent.trim(),
            ...Array.from(el.querySelectorAll('*'), (child) =>
              child.children.length === 0 ? child.textContent.trim() : '',
            ),
          ]);
          if (texts.some((text) => label.test(text))) return item;
        }
        return null;
      },
      10_000,
      what,
    ).catch(() => null);
    if (found === null)
      throw new DriverError(`${this.site}: ${what} not found`);
    await found.click();
  }

  /**
   * Renames the shown chat through the site's own controls; the title the
   * rename request carried (null when no rename request was sent, e.g. a
   * blocked one).
   */
  async rename(title: string): Promise<string | null> {
    const id = this.conversationId();
    if (id === null)
      throw new DriverError(`${this.site}: no conversation to rename`);
    if (this.site === 'chatgpt') {
      await this.clickFirst(['button[data-chat-title-menu]'], 'the title menu');
      await this.clickLabelled(/^rename$/i, 'the Rename item');
    } else if (this.site === 'claude') {
      await this.clickFirst(
        [
          '[data-testid="chat-header"] button[data-action="name"]',
          'button[data-testid="chat-title-menu"]',
        ],
        'the chat name',
      );
      await this.clickLabelled(/^rename$/i, 'the Rename item').catch(
        (error: unknown) => {
          // The name button may open the edit field directly.
          if (!(error instanceof DriverError)) throw error;
        },
      );
    } else {
      await this.clickFirst(
        [
          `bard-sidenav a[data-conversation-id="c_${id}"] ~ * button[data-test-id="actions-menu-button"]`,
          'bard-sidenav a[aria-current="page"] ~ * button[data-test-id="actions-menu-button"]',
          `side-navigation-v2 a[data-conversation-id="c_${id}"] ~ * button[data-test-id="actions-menu-button"]`,
          'side-navigation-v2 a[aria-current="page"] ~ * button[data-test-id="actions-menu-button"]',
        ],
        "the chat's menu",
      );
      await this.clickLabelled(/^rename$/i, 'the Rename item');
    }
    await waitFor(
      this.page,
      () =>
        this.page.evaluate(() => {
          const active = document.activeElement;
          return (
            active instanceof HTMLInputElement ||
            active instanceof HTMLTextAreaElement ||
            (active instanceof HTMLElement && active.isContentEditable)
          );
        }),
      10_000,
      'the rename field',
    ).catch(() => {
      throw new DriverError(
        `${this.site}: the rename field did not take focus`,
      );
    });
    const mark = this.live.requests.length;
    await this.selectAll();
    await this.page.keyboard.type(title, { delay: 8 });
    await this.page.keyboard.press('Enter');
    if (this.site === 'gemini') {
      await this.clickLabelled(/^rename$/i, 'the dialog Rename button').catch(
        () => undefined,
      );
    }
    return waitFor(
      this.page,
      () => {
        for (const request of this.live.requests.slice(mark)) {
          const sent = renameTitleOf(this.site, request);
          if (sent !== null) return { sent };
        }
        return null;
      },
      15_000,
      'the rename request',
    ).then(
      ({ sent }) => sent,
      () => null,
    );
  }

  /** Gemini: edits the last prompt to `text`, saved with Update or Enter. */
  async editLast(text: string, how: 'update' | 'enter'): Promise<Sent> {
    this.budget.take(this.site);
    const queries = await this.page.$$(
      'section[data-test-id="user-query"], user-query',
    );
    const last = queries.at(-1);
    if (last === undefined) throw new DriverError('gemini: no sent prompt');
    await last.hover();
    const edit = await last.$(
      'button[data-testid="user-turn-edit-button"], [data-test-id="prompt-edit-button"] button',
    );
    if (edit === null)
      throw new DriverError('gemini: the Edit button not found');
    await edit.click();
    const box = await waitFor(
      this.page,
      () =>
        this.page.$(
          '[data-testid="user-turn-edit-form"] textarea, .edit-mode .ql-editor[contenteditable="true"]',
        ),
      10_000,
      'the edit box',
    ).catch(() => {
      throw new DriverError('gemini: the edit box did not open');
    });
    await box.click();
    await this.selectAll();
    await this.page.keyboard.type(text, { delay: 8 });
    const mark = this.live.requests.length;
    const logMark = this.live.log.mark();
    if (how === 'update') {
      await this.clickFirst(
        [
          'button[data-testid="user-turn-edit-submit"]',
          '.edit-mode .update-button button',
        ],
        'the Update button',
      );
    } else {
      await this.page.keyboard.press('Enter');
    }
    const sent = await this.messageAfter(mark);
    await this.replySettled(logMark);
    return sent;
  }

  /** Gemini: regenerates the last reply. */
  async regenerate(): Promise<Sent> {
    this.budget.take(this.site);
    const responses = await this.page.$$(
      'section[data-test-id="model-response"], model-response',
    );
    const last = responses.at(-1);
    if (last === undefined) throw new DriverError('gemini: no reply');
    await last.hover();
    // Live 27 Dec 2026: Redo in the reply's action bar, shown once the
    // reply settled (a reply still thinking has no action bar).
    const button = await waitFor(
      this.page,
      () =>
        last.$(
          '[data-test-id="chat-response-action-bar"] button[data-testid="response-regenerate-button"], button[data-testid="response-regenerate-button"], button[data-test-id="regenerate-button"]',
        ),
      10_000,
      'the regenerate control',
    ).catch(() => {
      throw new DriverError('gemini: the regenerate control not found');
    });
    const mark = this.live.requests.length;
    const logMark = this.live.log.mark();
    await button.click();
    const sent = await this.messageAfter(mark);
    await this.replySettled(logMark);
    return sent;
  }

  async reload(): Promise<void> {
    await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
    await this.editor();
  }

  async close(): Promise<void> {
    if (!this.page.isClosed()) await this.page.close();
  }
}
