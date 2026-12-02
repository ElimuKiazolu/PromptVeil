/**
 * Dictionary names (P7.4): names in non-Latin scripts and lower-case names
 * with a cue, which the model misses, are found from the name lists.
 * Names are fictional combinations from the shipped word lists.
 */
import { real } from '../support/values.ts';
import { assert, assertNoReal, withTabs, type Check } from './common.ts';

export const dictionaryChecks: readonly Check[] = [
  {
    id: 'dictionary-scripts',
    title:
      'a Chinese name before 先生 and an Arabic name after السيد are masked and shown back in the reply',
    phase: 'P7.4',
    run: (h) =>
      withTabs(async (track) => {
        const chinese = real('李国强');
        const arabic = real('أشرف الخليفي');
        const tab = track(await h.openTab());
        const mark = h.logs.mark();
        const zh = await tab.send(`请把报告发给${chinese}先生。`, {
          newChat: true,
        });
        assertNoReal(zh.received, [chinese], 'the Chinese message');
        const ar = await tab.send(`أرسل الرسالة إلى السيد ${arabic} اليوم`, {
          newChat: true,
        });
        assertNoReal(ar.received, [arabic], 'the Arabic message');
        await h.logs.waitFor(
          / pipeline\.dictionary count=1$/,
          mark,
          10_000,
          'page',
        );
        await tab.waitForText([arabic]);
        return undefined;
      }),
  },
  {
    id: 'dictionary-lower-case',
    title:
      'a lower-case name after "my colleague" is masked; ordinary lower-case text is sent as written',
    phase: 'P7.4',
    run: (h) =>
      withTabs(async (track) => {
        const name = real('olivia hughes');
        const tab = track(await h.openTab());
        const cued = await tab.send(
          `please email my colleague ${name} about the rota`,
          { newChat: true },
        );
        assertNoReal(cued.received, [name], 'the cued message');
        const plain = 'we will see the team tomorrow and grace the event';
        const sent = await tab.send(plain, { newChat: true });
        assert(sent.received === plain, 'ordinary lower-case text changed');
        return undefined;
      }),
  },
];
