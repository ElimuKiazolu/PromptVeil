/**
 * npm run live:verify: after live:setup, checks under automation that the
 * dedicated profile has the devlogs build loaded, that it is the build on
 * disk, and that each site opens signed in (its composer is shown). A site
 * that is not ready leaves a screenshot of its conversation area (never the
 * sidebar) in the reports folder, under verify-<date-time>/.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { conversationShot, launchLive, sleep } from './browser.ts';
import { readConfig } from './config.ts';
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
  const shots = join(
    readConfig().reportsDir,
    `verify-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`,
  );
  for (const site of SITES) {
    let driver: SiteDriver | null = null;
    try {
      driver = await SiteDriver.load(live, site, new Budget(0));
      await driver.ready();
      await sleep(2_000);
      const ready = live.log.matching(/ net\.ready/).length > 0;
      console.info(
        `${site}: signed in, composer shown${ready ? ', net ready' : ''}`,
      );
      await driver.close();
    } catch (error) {
      let shot = '';
      if (driver !== null && !driver.page.isClosed()) {
        mkdirSync(shots, { recursive: true });
        const file = join(shots, `${site}.png`) as `${string}.png`;
        if (await conversationShot(driver.page, file))
          shot = `; screenshot ${file}`;
        await driver.close();
      }
      console.info(
        `${site}: ${error instanceof SiteStopped ? `stopped (${error.reason})` : `not ready (${error instanceof Error ? error.message : String(error)})`}${shot}`,
      );
    }
  }
} finally {
  await live.close();
}
