/**
 * The onboarding page (S7, U1), opened once on install and again from the
 * options page: three short steps. 1. What PromptVeil does, on which sites,
 * and how stand-ins work (a before and after of a fictional prompt). 2. How
 * it asks (the Review panel setting) and where the settings are. 3. Try
 * it: a fictional test prompt copied with one click and the sites to paste
 * it in. Finishing stores `onboardingDone`. Nothing here is sent anywhere.
 */
import { useState } from 'react';
import markUrl from '@/assets/brand/mark.svg';
import type { Mode, SiteId } from '@/src/shared/settings.ts';
import { Button, Chip, Notice } from '@/src/ui/pages/controls.tsx';
import { useSettings } from '@/src/ui/pages/use-settings.ts';
import {
  openFeedback,
  shippedSites,
  siteList,
  SITE_LABELS,
  SITE_ORIGINS,
} from '@/src/ui/pages/sites.ts';

/** A fictional prompt (spec examples and reserved values only). */
export const TEST_PROMPT =
  'Please draft a short note to Priya Venkataraman (priya.v@example.com, +44 20 7946 0958) confirming our meeting on Friday at Corvane Logistics.';

/** What the AI sees instead, piece by piece (stand-ins marked). */
const BEFORE_AFTER: readonly { text: string; real?: string }[] = [
  { text: 'Please draft a short note to ' },
  { text: 'Dana Whitfield', real: 'Priya Venkataraman' },
  { text: ' (' },
  { text: 'dana.w@example.net', real: 'priya.v@example.com' },
  { text: ', ' },
  { text: '+44 20 7946 0321', real: '+44 20 7946 0958' },
  { text: ') confirming our meeting on Friday at ' },
  { text: 'Harlow Freight', real: 'Corvane Logistics' },
  { text: '.' },
];

const MODES: readonly { value: Mode; title: string; detail: string }[] = [
  {
    value: 'auto',
    title: 'Ask me when something may be personal data',
    detail:
      'Clear cases are replaced at once; the Review panel opens when PromptVeil is unsure.',
  },
  {
    value: 'review',
    title: 'Show me every message with a stand-in first',
    detail: 'The Review panel opens before each such message is sent.',
  },
  {
    value: 'off',
    title: 'Never ask',
    detail: 'Everything PromptVeil finds is replaced without a panel.',
  },
];

const STEPS = ['What it does', 'How it asks', 'Try it'] as const;

function SiteButtons({ sites }: { sites: readonly SiteId[] }) {
  return (
    <span className="flex flex-wrap gap-2">
      {sites.map((site) => (
        <Button
          key={site}
          onClick={() => {
            void browser.tabs.create({ url: `${SITE_ORIGINS[site]}/` });
          }}
        >
          Open {SITE_LABELS[site]}
        </Button>
      ))}
    </span>
  );
}

export default function App() {
  const { settings, change, failed } = useSettings();
  const [step, setStep] = useState(0);
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sites = shippedSites();

  const apply = (next: Parameters<typeof change>[0]): void => {
    change(next).then(
      () => {
        setError(null);
      },
      () => {
        setError('That setting could not be saved. Try again.');
      },
    );
  };

  const copyTest = (then?: SiteId): void => {
    navigator.clipboard.writeText(TEST_PROMPT).then(
      () => {
        setCopied('yes');
        if (then !== undefined) {
          void browser.tabs.create({ url: `${SITE_ORIGINS[then]}/` });
        }
      },
      () => {
        setCopied('no');
      },
    );
  };

  return (
    <main className="mx-auto max-w-2xl p-6 font-sans text-graphite dark:text-mist">
      <header className="flex items-center gap-3">
        <img src={markUrl} alt="" width={36} height={36} />
        <h1 className="text-2xl font-medium">Welcome to PromptVeil</h1>
      </header>
      <ol aria-label="Steps" className="mt-4 flex gap-4 text-sm">
        {STEPS.map((name, index) => (
          <li
            key={name}
            aria-current={index === step ? 'step' : undefined}
            className={
              index === step
                ? 'font-medium text-spruce underline underline-offset-4 dark:text-mist'
                : 'text-graphite/70 dark:text-mist/70'
            }
          >
            {(index + 1).toString()}. {name}
          </li>
        ))}
      </ol>
      {failed ? (
        <Notice tone="error">
          Your settings could not be read. Close this tab and open it again from
          PromptVeil’s settings.
        </Notice>
      ) : null}
      {error === null ? null : <Notice tone="error">{error}</Notice>}

      {step === 0 ? (
        <section aria-labelledby="pv-step-1" className="mt-4 space-y-3">
          <h2 id="pv-step-1" className="text-lg font-medium">
            Your personal data stays out of AI chats
          </h2>
          <p>
            On {siteList(sites)}, PromptVeil replaces names, emails, phone
            numbers, ID and card numbers and other personal data in your message
            with realistic <strong>stand-ins</strong> before it is sent, and
            puts the real values back in the reply on your screen. The AI only
            ever sees the stand-ins.
          </p>
          <div className="rounded-[10px] border border-spruce/15 p-3 text-sm dark:border-mist/20">
            <p className="font-medium">You write</p>
            <p className="mt-1">{TEST_PROMPT}</p>
            <p className="mt-3 font-medium">The AI sees (for example)</p>
            <p className="mt-1 leading-7">
              {BEFORE_AFTER.map((piece, index) =>
                piece.real === undefined ? (
                  <span key={index}>{piece.text}</span>
                ) : (
                  <Chip key={index}>{piece.text}</Chip>
                ),
              )}
            </p>
          </div>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>
              A stand-in has the same format as the real value (an email stays
              an email) and stays the same for the whole chat, so the answer
              still makes sense.
            </li>
            <li>
              Everything runs on this device: no account, no server, nothing
              about your messages is collected.
            </li>
            <li>
              The mark next to the send button shows what PromptVeil did; hover
              over a restored value to see that it was protected.
            </li>
          </ul>
        </section>
      ) : null}

      {step === 1 ? (
        <section aria-labelledby="pv-step-2" className="mt-4 space-y-3">
          <h2 id="pv-step-2" className="text-lg font-medium">
            When should PromptVeil ask you?
          </h2>
          <fieldset className="space-y-2">
            <legend className="sr-only">Review panel</legend>
            {MODES.map((mode) => (
              <label
                key={mode.value}
                className="flex cursor-pointer gap-2 rounded-[10px] border border-spruce/15 p-3 dark:border-mist/20"
              >
                <input
                  type="radio"
                  name="mode"
                  value={mode.value}
                  checked={settings?.mode === mode.value}
                  disabled={settings === null}
                  onChange={() => {
                    apply({ mode: mode.value });
                  }}
                  className="mt-1 accent-spruce dark:accent-mist"
                />
                <span>
                  <span className="block font-medium">{mode.title}</span>
                  <span className="block text-sm">{mode.detail}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <h3 className="font-medium">Where the settings are</h3>
          <p className="text-sm">
            Click the PromptVeil icon in the browser’s toolbar (pin it from the
            puzzle-piece menu) to see what it did in the current tab, pause it
            or switch profiles. <strong>Settings</strong> there opens every
            option: data types, custom terms, your own stand-ins, private
            topics, work profiles, the privacy log and backups.
          </p>
          <Button
            onClick={() => {
              void browser.runtime.openOptionsPage();
            }}
          >
            Open the settings
          </Button>
        </section>
      ) : null}

      {step === 2 ? (
        <section aria-labelledby="pv-step-3" className="mt-4 space-y-3">
          <h2 id="pv-step-3" className="text-lg font-medium">
            Try it with a test message
          </h2>
          <p className="text-sm">
            The test message holds only made-up details. Copy it, open a chat,
            paste it and send: the request carries stand-ins, and the reply
            shows the real details again.
          </p>
          <p className="rounded-[10px] border border-spruce/15 p-3 text-sm dark:border-mist/20">
            {TEST_PROMPT}
          </p>
          <span className="flex flex-wrap gap-2">
            {sites.map((site) => (
              <Button
                key={site}
                primary
                onClick={() => {
                  copyTest(site);
                }}
              >
                Copy and open {SITE_LABELS[site]}
              </Button>
            ))}
            <Button
              onClick={() => {
                copyTest();
              }}
            >
              Copy only
            </Button>
          </span>
          {copied === 'yes' ? (
            <p role="status" className="text-sm">
              Copied. Paste it into the chat box (Ctrl+V) and send.
            </p>
          ) : null}
          {copied === 'no' ? (
            <Notice tone="error">
              The browser did not allow copying. Select the message above and
              copy it yourself.
            </Notice>
          ) : null}
          <p className="text-sm">
            Chats you already have open: reload them once so PromptVeil can
            protect them.
          </p>
        </section>
      ) : null}

      <footer className="mt-6 flex flex-wrap items-center justify-between gap-2">
        <span className="flex gap-2">
          {step > 0 ? (
            <Button
              onClick={() => {
                setStep(step - 1);
              }}
            >
              Back
            </Button>
          ) : null}
          {step < STEPS.length - 1 ? (
            <Button
              primary
              onClick={() => {
                setStep(step + 1);
              }}
            >
              Next
            </Button>
          ) : (
            <Button
              primary
              disabled={settings === null}
              onClick={() => {
                apply({ onboardingDone: true });
                window.close();
              }}
            >
              Done
            </Button>
          )}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {step === STEPS.length - 1 ? <SiteButtons sites={sites} /> : null}
          <Button
            label="Give feedback (opens a form in a new tab)"
            onClick={openFeedback}
          >
            Give feedback
          </Button>
        </span>
      </footer>
    </main>
  );
}
