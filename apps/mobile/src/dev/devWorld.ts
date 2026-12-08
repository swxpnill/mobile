import { type RenamedWorld, renameSampleWorld } from '@tonnage/shared';
import values from 'tonnage-dev-world';

/**
 * Local dev data: `apps/mobile/dev-world.local.json` (gitignored, never committed) maps sample-world
 * values (names, mobiles, GSTINs, company codes) to the ones a developer wants to see in the app.
 * metro.config.js resolves `tonnage-dev-world` to it, or to the empty `no-dev-world.json` when the
 * file is missing; jest always gets the empty one. Restart Metro with `--clear` after adding,
 * changing or removing the file, then Reset demo data.
 */
export function devWorldFixtures(): RenamedWorld | undefined {
  return Object.keys(values).length > 0 ? renameSampleWorld(values) : undefined;
}
