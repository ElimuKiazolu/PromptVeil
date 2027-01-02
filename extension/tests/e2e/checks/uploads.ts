/**
 * The upload guard (1.0.2) on the ChatGPT and claude.ai copies: files added
 * through the page's file input are read on the device; a text file with
 * an email address shows the count in the warning, and goes only after
 * "Upload anyway" (then it is in the privacy log's summary); after
 * "Remove file" it never reaches the site; an image is named as not
 * checked; a file with nothing found goes without a warning; a file the
 * page makes itself (never added by the user) is blocked.
 *
 * The files' contents are generated fictional values, not registered as
 * real: an upload the user lets through carries its file as it is, which
 * the audit must not count.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHATGPT,
  CLAUDE,
  sleep,
  waitFor,
  type SiteProfile,
  type Tab,
} from '../support/browser.ts';
import { UPLOAD_HOST } from '../support/site.ts';
import { generated } from '../support/values.ts';
import { assert, withTabs, type Check } from './common.ts';
import { askFrom, openDashboard } from './dashboard.ts';

/** Clicks the warning's button by its words (inside the dialog). */
async function choose(
  tab: Tab,
  words: 'Upload anyway' | 'Remove file',
): Promise<void> {
  const dialog = await waitFor(
    () => tab.page.$('::-p-aria([role="alertdialog"])'),
    10_000,
    'the upload warning',
  );
  const buttons = await dialog.$$('button');
  for (const button of buttons) {
    if ((await button.evaluate((el) => el.textContent)) === words) {
      await button.click();
      return;
    }
  }
  throw new Error(`no "${words}" button in the warning`);
}

const siteName = (profile: SiteProfile): string =>
  profile === CHATGPT ? 'chatgpt' : 'claude';

/** Writes `files` to a fresh folder; returns their paths and a cleanup. */
function onDisk(files: Record<string, Buffer | string>): {
  paths: Record<string, string>;
  done: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), 'pv-e2e-upload-'));
  const paths: Record<string, string> = {};
  for (const [name, content] of Object.entries(files)) {
    paths[name] = join(dir, name);
    writeFileSync(paths[name], content);
  }
  return {
    paths,
    done: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function attach(tab: Tab, path: string): Promise<void> {
  const input = await tab.page.$('input#upload');
  assert(input !== null, 'no file input on the copy');
  await input.uploadFile(path);
}

const uploadLines = (tab: Tab): Promise<string[]> =>
  tab.page.$$eval('#uploads div', (lines) => lines.map((l) => l.textContent));

/** The warning's text, once shown. */
async function warningText(tab: Tab): Promise<string> {
  const dialog = await waitFor(
    () => tab.page.$('::-p-aria([role="alertdialog"])'),
    10_000,
    'the upload warning',
  );
  return dialog.evaluate((el) => el.textContent);
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function checksFor(profile: SiteProfile): Check[] {
  const site = siteName(profile);
  return [
    {
      id: `upload-warned-${site}`,
      title: `${site}: a text file with an email shows the count, and uploads only after "Upload anyway" (logged)`,
      phase: '1.0.2',
      run: (h) =>
        withTabs(async (track) => {
          const email = generated.email(`upload ${site}`);
          const files = onDisk({
            'notes.txt': `Reply to ${email} by Friday.\n`,
          });
          try {
            const tab = track(await h.openTab(undefined, profile));
            const before = h.site.uploads.length;
            await attach(tab, files.paths['notes.txt'] ?? '');
            const text = await warningText(tab);
            assert(
              text.includes('This file contains 1 email'),
              `warning: ${text}`,
            );
            assert(
              text.includes("can't replace data inside files"),
              'no file note',
            );
            assert(
              !text.includes('notes.txt'),
              'the warning shows the file name',
            );
            // Nothing went while the warning is open.
            await sleep(1000);
            assert(
              h.site.uploads.length === before,
              'uploaded before the choice',
            );
            await choose(tab, 'Upload anyway');
            await waitFor(
              async () => (await uploadLines(tab)).includes('Uploaded'),
              15_000,
              'the upload',
            );
            assert(
              h.site.uploads.length === before + 1,
              'no upload reached the site',
            );
            const page = track(
              await openDashboard(h, `?id=${h.extensionId()}`),
            );
            const summary = (await askFrom(page, h.extensionId(), {
              v: 1,
              type: 'log-summary',
            })) as { data?: { days?: { uploaded?: number }[] } };
            const uploaded = (summary.data?.days ?? []).reduce(
              (sum, day) => sum + (day.uploaded ?? 0),
              0,
            );
            assert(uploaded >= 1, 'no "file uploaded" row in the privacy log');
          } finally {
            files.done();
          }
          return undefined;
        }),
    },
    {
      id: `upload-removed-${site}`,
      title: `${site}: after "Remove file" the file never reaches the site; an image is named as not checked`,
      phase: '1.0.2',
      run: (h) =>
        withTabs(async (track) => {
          const files = onDisk({
            'list.csv': `name,email\nx,${generated.email(`remove ${site}`)}\n`,
            'photo.png': PNG,
          });
          try {
            const tab = track(await h.openTab(undefined, profile));
            const before = h.site.uploads.length;
            await attach(tab, files.paths['list.csv'] ?? '');
            await warningText(tab);
            await choose(tab, 'Remove file');
            await waitFor(
              async () =>
                (await uploadLines(tab)).some((line) =>
                  line.startsWith('Upload failed'),
                ),
              15_000,
              'the failed upload',
            );
            await attach(tab, files.paths['photo.png'] ?? '');
            const text = await warningText(tab);
            assert(
              text.includes("PromptVeil doesn't check images"),
              `warning: ${text}`,
            );
            await choose(tab, 'Remove file');
            await waitFor(
              async () =>
                (await uploadLines(tab)).filter((line) =>
                  line.startsWith('Upload failed'),
                ).length === 2,
              15_000,
              'the second failed upload',
            );
            assert(
              h.site.uploads.length === before,
              'a removed file reached the site',
            );
          } finally {
            files.done();
          }
          return undefined;
        }),
    },
    {
      id: `upload-clean-and-unconfirmed-${site}`,
      title: `${site}: a file with nothing found uploads without a warning; a file the page makes itself is blocked`,
      phase: '1.0.2',
      run: (h) =>
        withTabs(async (track) => {
          const files = onDisk({
            'figures.csv': 'quarter,total\nQ1,42\nQ2,57\n',
          });
          try {
            const tab = track(await h.openTab(undefined, profile));
            const before = h.site.uploads.length;
            await attach(tab, files.paths['figures.csv'] ?? '');
            await waitFor(
              async () => (await uploadLines(tab)).includes('Uploaded'),
              15_000,
              'the clean upload',
            );
            assert(
              (await tab.page.$('::-p-aria([role="alertdialog"])')) === null,
              'a warning for a clean file',
            );
            assert(
              h.site.uploads.length === before + 1,
              'the clean file did not arrive',
            );
            // The page uploads a file of its own making.
            const outcome = await tab.page.evaluate(
              async (isChatGpt, uploadHost) => {
                const file = new File(['made by the page'], 'page.txt');
                if (isChatGpt) {
                  return new Promise<string>((resolve) => {
                    const xhr = new XMLHttpRequest();
                    xhr.open(
                      'PUT',
                      `https://${uploadHost}/files/page-made/raw?sig=e2e`,
                    );
                    xhr.addEventListener('load', () => {
                      resolve('sent');
                    });
                    xhr.addEventListener('error', () => {
                      resolve('blocked');
                    });
                    xhr.send(file);
                  });
                }
                const form = new FormData();
                form.append('file', file);
                return fetch('/api/organizations/org-e2e/upload', {
                  method: 'POST',
                  body: form,
                }).then(
                  () => 'sent',
                  () => 'blocked',
                );
              },
              profile === CHATGPT,
              UPLOAD_HOST,
            );
            assert(outcome === 'blocked', `a page-made file was ${outcome}`);
            assert(
              h.site.uploads.length === before + 1,
              'the page-made file arrived',
            );
          } finally {
            files.done();
          }
          return undefined;
        }),
    },
  ];
}

export const uploadChecks: readonly Check[] = [
  ...checksFor(CHATGPT),
  ...checksFor(CLAUDE),
];
