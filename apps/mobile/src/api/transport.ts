import AsyncStorage from '@react-native-async-storage/async-storage';
import { createMockApi, type MockApi } from '@tonnage/mock-api';
import { NetworkError, type Transport, type TransportResponse } from '@tonnage/shared';
import { devWorldFixtures } from '../dev/devWorld';

/** `mock` (default): the in-app mock API. `http`: the real backend at EXPO_PUBLIC_API_URL. */
export const API_MODE: 'mock' | 'http' =
  process.env.EXPO_PUBLIC_API_MODE === 'http' ? 'http' : 'mock';

let override: Transport | null = null;
let http: Transport | null = null;

/**
 * The single in-app mock lives on `globalThis`: Fast Refresh re-runs this module when files it
 * depends on change, and a second mock would split reads and writes between two copies.
 */
const holder = globalThis as { __tonnageMockApi?: Promise<MockApi> | null };

/** Where the in-app mock keeps its state. */
export const MOCK_STORAGE_KEY = 'tonnage.mockState.v5';
/** Earlier keys (older saved worlds); deleted on start so no stale copy stays on the phone. */
export const LEGACY_MOCK_STORAGE_KEYS = [
  'tonnage.mockState',
  'tonnage.mockState.v2',
  'tonnage.mockState.v3',
  'tonnage.mockState.v4',
] as const;

/**
 * The single in-app mock, persisted to AsyncStorage, with the demo orders. It shows the local dev
 * data when `dev-world.local.json` exists (see `src/dev/devWorld.ts`), else the neutral sample world.
 */
export function getMockApi(): Promise<MockApi> {
  holder.__tonnageMockApi ??= AsyncStorage.multiRemove([...LEGACY_MOCK_STORAGE_KEYS]).then(() =>
    createMockApi({ storage: AsyncStorage, storageKey: MOCK_STORAGE_KEY, fixtures: devWorldFixtures(), seedOrders: true }),
  );
  return holder.__tonnageMockApi;
}

export async function getTransport(): Promise<Transport> {
  if (override) return override;
  if (API_MODE === 'mock') return (await getMockApi()).transport;
  http ??= createHttpTransport(process.env.EXPO_PUBLIC_API_URL ?? '');
  return http;
}

/** Replaces the in-app mock (tests): its transport and its demo controls are then the same instance. */
export function setMockApi(api: MockApi | null): void {
  holder.__tonnageMockApi = api ? Promise.resolve(api) : null;
}

/** Replaces the transport (tests). `null` restores the default. */
export function setTransport(t: Transport | null): void {
  override = t;
}

/** `fetch` behind the `Transport` interface: JSON in and out, lower-case headers. */
export function createHttpTransport(baseUrl: string, fetchFn: typeof fetch = fetch): Transport {
  const root = baseUrl.replace(/\/+$/, '');
  return {
    async request(req): Promise<TransportResponse> {
      let res: Response;
      try {
        res = await fetchFn(`${root}${req.path}`, {
          method: req.method,
          headers: {
            accept: 'application/json',
            ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
            ...req.headers,
          },
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
        });
      } catch (e) {
        throw new NetworkError(e instanceof Error ? e.message : undefined);
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const text = await res.text();
      let body: unknown = null;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = { code: 'INTERNAL', message: 'Something went wrong' };
        }
      }
      return { status: res.status, headers, body };
    },
  };
}
