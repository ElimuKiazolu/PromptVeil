/**
 * Store images for the Chrome Web Store and Edge Add-ons (P15): screenshots
 * at 1280×800 of the extension on the local copies of ChatGPT and Claude
 * (tests/e2e/support; nothing contacts the real sites), with fictional
 * data only, plus the small promo tile (440×280) and Edge's store logo
 * (300×300) drawn from the brand mark. Written to ../store/assets/.
 *
 * Usage (after `npm run e2e:build`): node scripts/store-assets.ts
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from 'puppeteer-core';
import {
  CHATGPT,
  launch,
  sleep,
  waitFor,
  type Tab,
} from '../tests/e2e/support/browser.ts';
import { startSite } from '../tests/e2e/support/site.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT = fileURLToPath(new URL('../../store/assets/', import.meta.url));
const WIDTH = 1280;
const HEIGHT = 800;

/** Fictional values (spec examples, reserved ranges). */
const PROMPT =
  'Write a short reference for Priya Venkataraman (priya.v@example.com, 020 7946 0958), who has worked with us at Corvane Logistics since 2019.';

async function shot(page: Page, name: string): Promise<void> {
  await sleep(600);
  await page.screenshot({ path: `${OUT}${name}.png`, type: 'png' });
  console.log(`wrote ${name}.png`);
}

/**
 * The copies carry the sites' markup without their styles; for the images
 * they get a plain, neutral chat layout (not either site's look): one
 * column, the composer at the bottom, the copies' test-only controls
 * hidden. PromptVeil's own UI (shadow roots) is untouched.
 */
const NEUTRAL_CSS = `
  * { font-family: 'Segoe UI', system-ui, sans-serif !important; }
  html, body { background: #ffffff !important; color: #1f2328 !important; }
  body { max-width: 820px; margin: 0 auto !important; padding: 36px 28px 260px !important; font-size: 16px !important; line-height: 1.6 !important; }
  input[type='file'], input:not([type]), [hidden], h1 { display: none !important; }
  a { color: #1f2328 !important; text-decoration: none !important; }
  button { font-size: 13px !important; border: 1px solid #d0d7de !important; background: #f6f8fa !important; border-radius: 8px !important; color: #57606a !important; min-height: 24px; }
  [data-pv-composer] { position: fixed !important; left: 50% !important; bottom: 28px !important; transform: translateX(-50%) !important; width: 760px !important; background: #ffffff !important; border: 1px solid #d0d7de !important; border-radius: 22px !important; padding: 14px 18px !important; box-shadow: 0 6px 24px rgba(0,0,0,0.08) !important; }
  [contenteditable='true'] { outline: none !important; min-height: 44px !important; border: none !important; }
  a, button, ul, li { display: none !important; }
  [data-pv-composer] button { display: inline-flex !important; }
`;

async function sized(tab: Tab): Promise<void> {
  await tab.page.setViewport({ width: WIDTH, height: HEIGHT });
  await tab.page.addStyleTag({ content: NEUTRAL_CSS });
  await tab.page.evaluate((selector) => {
    const editor = document.querySelector(selector);
    const box = editor?.closest('form') ?? editor?.parentElement ?? null;
    box?.setAttribute('data-pv-composer', '');
  }, tab.profile.editor);
}

async function aria(page: Page, role: string, name: string) {
  return waitFor(
    () => page.$(`::-p-aria([name="${name}"][role="${role}"])`),
    15_000,
    `${role} "${name}"`,
  );
}

/** A page drawn from markup at an exact size (promo tile, logo). */
async function drawn(
  page: Page,
  html: string,
  width: number,
  height: number,
  name: string,
): Promise<void> {
  await page.setViewport({ width, height });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: `${OUT}${name}.png`, type: 'png' });
  console.log(`wrote ${name}.png`);
}

mkdirSync(OUT, { recursive: true });
const site = await startSite();
const h = await launch(site, `${ROOT}.output/chrome-mv3-e2e`);
// The copies' CSP allows nonced styles only; the image-only stylesheet
// above needs to pass (screenshots, never the browser checks).
h.browser.on('targetcreated', (target) => {
  void target.page().then((page) => page?.setBypassCSP(true));
});
try {
  // 1. The Review panel before a send (ChatGPT copy).
  const chat = await h.openTab(undefined, CHATGPT);
  await chat.newChat();
  await sized(chat);
  await chat.type(PROMPT);
  await sleep(1500);
  await chat.page.keyboard.down('Alt');
  await chat.page.keyboard.down('Shift');
  await chat.page.keyboard.press('KeyP');
  await chat.page.keyboard.up('Shift');
  await chat.page.keyboard.up('Alt');
  await aria(chat.page, 'button', 'Send protected');
  await shot(chat.page, '1-review-panel');
  // 2. The reply with the real values restored.
  await (await aria(chat.page, 'button', 'Send protected')).click();
  await chat.waitForText(['Priya Venkataraman'], 20_000);
  await sleep(1500);
  await shot(chat.page, '2-restored-reply');

  // 3. The popup for that tab: the last message's stand-ins.
  const worker = await h.worker();
  const tabId = await worker.evaluate(async () => {
    const tabs = Reflect.get(
      Reflect.get(globalThis, 'chrome') as object,
      'tabs',
    ) as {
      query(info: object): Promise<{ id?: number }[]>;
    };
    const found = await tabs.query({ url: ['https://chatgpt.com/*'] });
    return found.at(-1)?.id ?? -1;
  });
  const popup = await h.browser.newPage();
  await popup.setViewport({ width: WIDTH, height: HEIGHT });
  await popup.goto(
    `chrome-extension://${h.extensionId()}/popup.html#tab=${tabId.toString()}`,
  );
  await popup.waitForSelector('::-p-text(Protecting ChatGPT.)');
  await popup.addStyleTag({
    content:
      'html { background: #dfe5e1 !important; } body { display: flex; justify-content: center; padding-top: 72px; } main { border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,0.25); }',
  });
  await shot(popup, '3-popup');
} finally {
  await h.close();
}

// The settings and onboarding pages as users get them: the production
// build (it names only the sites it runs on). The topic is added through
// the form, as a user would.
const shipped = await launch(site, `${ROOT}.output/chrome-mv3`);
try {
  const options = await shipped.browser.newPage();
  await options.setViewport({ width: WIDTH, height: HEIGHT });
  await options.goto(
    `chrome-extension://${shipped.extensionId()}/options.html`,
  );
  await options.waitForSelector('nav');
  await (
    await waitFor(
      () => options.$('nav ::-p-text(Private topics)'),
      5_000,
      'Private topics',
    )
  ).click();
  await sleep(500);
  const fill = async (label: string, text: string): Promise<void> => {
    const field = await waitFor(
      () => options.$(`::-p-aria(${label})`),
      5_000,
      label,
    );
    await field.click();
    await options.keyboard.type(text);
  };
  await fill('Name', 'health');
  await fill(
    'What it is about',
    'My own health: conditions, treatment, medication and appointments with doctors.',
  );
  await fill(
    'Keywords (optional, separated by commas; plurals and other endings are found too)',
    'biopsy, diagnosis',
  );
  await (await aria(options, 'button', 'Add topic')).click();
  await sleep(800);
  await shot(options, '4-private-topics');

  const intro = await shipped.browser.newPage();
  await intro.setViewport({ width: WIDTH, height: HEIGHT });
  await intro.goto(
    `chrome-extension://${shipped.extensionId()}/onboarding.html`,
  );
  await intro.waitForSelector('h1');
  await shot(intro, '5-onboarding');

  // Promo tile and store logo from the brand mark.
  const mark = readFileSync(`${ROOT}assets/brand/icon-full.svg`, 'utf8');
  const markData = `data:image/svg+xml;base64,${Buffer.from(mark).toString('base64')}`;
  const canvas = await shipped.browser.newPage();
  await drawn(
    canvas,
    `<html><body style="margin:0;width:440px;height:280px;background:#17322B;display:flex;align-items:center;gap:22px;padding:0 32px;box-sizing:border-box;font-family:'Segoe UI',system-ui,sans-serif;color:#EEF1EE">
      <img src="${markData}" width="96" height="96" alt="">
      <div><div style="font-size:34px;font-weight:600">PromptVeil</div>
      <div style="font-size:17px;line-height:1.35;margin-top:8px">Personal data out of AI chats.<br>Stand-ins in, real values back.<br><span style="color:#D08155">On your device.</span></div></div>
    </body></html>`,
    440,
    280,
    'promo-small-440x280',
  );
  await drawn(
    canvas,
    `<html><body style="margin:0;width:300px;height:300px;display:flex;align-items:center;justify-content:center;background:transparent"><img src="${markData}" width="300" height="300" alt=""></body></html>`,
    300,
    300,
    'edge-logo-300x300',
  );
} finally {
  await shipped.close();
  await site.close();
}
