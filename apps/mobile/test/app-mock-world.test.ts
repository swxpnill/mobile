import AsyncStorage from '@react-native-async-storage/async-storage';
import { getMockApi, LEGACY_MOCK_STORAGE_KEYS, MOCK_STORAGE_KEY, setMockApi } from '../src/api/transport';
import { devWorldFixtures } from '../src/dev/devWorld';

afterEach(async () => {
  setMockApi(null);
  await AsyncStorage.clear();
});

const names = async () => (await (await getMockApi()).controls.listUsers()).map((u) => u.name);

describe("the app's in-app mock", () => {
  it('without local dev data (jest, CI, a fresh clone) it is the neutral sample world with demo orders', async () => {
    expect(devWorldFixtures()).toBeUndefined();
    expect(await names()).toContain('Rahul Mehta');
  });

  it('deletes every older saved world and keeps its own under a new key', async () => {
    for (const key of LEGACY_MOCK_STORAGE_KEYS) await AsyncStorage.setItem(key, '{"v":1}');
    await getMockApi();
    for (const key of LEGACY_MOCK_STORAGE_KEYS) expect(await AsyncStorage.getItem(key)).toBeNull();
    expect(LEGACY_MOCK_STORAGE_KEYS).not.toContain(MOCK_STORAGE_KEY);
  });
});
