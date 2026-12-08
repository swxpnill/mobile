import { SAMPLE_MASTERS } from './sample-masters.ts';
import { SAMPLE_WORLD, type SampleWorld } from './sample-world.ts';

/** Sample-world value → the value to show instead (names, numbers, GSTINs, company codes). */
export type WorldValues = Readonly<Record<string, string>>;

export interface RenamedWorld {
  world: SampleWorld;
  masters: typeof SAMPLE_MASTERS;
}

function swap<T>(value: T, values: WorldValues): T {
  if (typeof value === 'string') return (values[value] ?? value) as T;
  if (Array.isArray(value)) return value.map((v) => swap(v, values)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'ids' ? v : swap(v, values)])) as T;
  }
  return value;
}

/**
 * The sample world and masters with whole string values swapped (never parts of a string), so a
 * value that appears twice (a user's mobile that is also a contact's) changes in both places. Ids
 * are never touched, so the demo orders seed onto the result unchanged.
 *
 * Used by the app in development to show local data that is never committed (see
 * `apps/mobile/dev-world.local.json`); tests and the API seed use the sample world as it is.
 */
export function renameSampleWorld(values: WorldValues): RenamedWorld {
  return { world: swap(SAMPLE_WORLD, values), masters: swap(SAMPLE_MASTERS, values) };
}
