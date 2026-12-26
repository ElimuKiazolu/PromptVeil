/**
 * npm run live:verify: after live:setup, checks under automation that the
 * dedicated profile has the devlogs build loaded, that it is the build on
 * disk, and that each site opens signed in (its composer is shown).
 */
import { launchLive, sleep } from './browser.ts';
import { Budget } from './lib/budget.ts';
import { SiteStopped } from './lib/stops.ts';
import { SITES } from './lib/types.ts';
import { SiteDriver } from './sites.ts';

const live = await launchLive();
try {
  console.info(`extension ${live.extensionId}`);
  const { loaded, disk } = await live.buildStamp();
  console.info(
    loaded === disk
      ? 'build: the loaded extension is the devlogs build on disk'
      : 'build: the loaded extension differs from the devlogs build (npm run live reloads it)',
  );
  for (const site of SITES) {
    try {
      const driver = await SiteDriver.open(live, site, new Budget(0));
      await sleep(2_000);
      const ready = live.log.matching(/ net\.ready/).length > 0;
      console.info(
        `${site}: signed in, composer shown${ready ? ', net ready' : ''}`,
      );
      await driver.close();
    } catch (error) {
      console.info(
        `${site}: ${error instanceof SiteStopped ? `stopped (${error.reason})` : `not ready (${error instanceof Error ? error.message : String(error)})`}`,
      );
    }
  }
} finally {
  await live.close();
}
