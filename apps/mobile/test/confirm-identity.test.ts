// TON-62 PR 2, canvas 60: "Confirm it's you" before risky actions, for owner and city staff.
import * as LocalAuthentication from 'expo-local-authentication';
import { confirmIdentity, resetConfirmWindow } from '../src/auth/unlock/confirmIdentity';
import { useSession } from '../src/auth/session';

const LA = LocalAuthentication as unknown as { authenticateAsync: jest.Mock };
const MIN = 60_000;
let now = 1_000_000;

beforeEach(() => {
  jest.clearAllMocks();
  resetConfirmWindow();
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  LA.authenticateAsync.mockResolvedValue({ success: true });
});

describe('confirmIdentity', () => {
  it('owner is prompted, and a second action within 2 minutes is not', async () => {
    expect(await confirmIdentity('owner', "Confirm it's you to delete this order")).toBe(true);
    expect(LA.authenticateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ promptMessage: "Confirm it's you to delete this order", disableDeviceFallback: false }),
    );
    now += 2 * MIN - 1;
    expect(await confirmIdentity('owner', 'again')).toBe(true);
    expect(LA.authenticateAsync).toHaveBeenCalledTimes(1);
  });

  it('after 2 minutes it prompts again', async () => {
    await confirmIdentity('city_staff', 'first');
    now += 2 * MIN;
    await confirmIdentity('city_staff', 'second');
    expect(LA.authenticateAsync).toHaveBeenCalledTimes(2);
  });

  it('a cancel is false and opens no window', async () => {
    LA.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
    expect(await confirmIdentity('owner', 'x')).toBe(false);
    expect(await confirmIdentity('owner', 'y')).toBe(true);
    expect(LA.authenticateAsync).toHaveBeenCalledTimes(2);
  });

  it('plant roles are not prompted', async () => {
    expect(await confirmIdentity('plant_head', 'x')).toBe(true);
    expect(await confirmIdentity('supervisor', 'x')).toBe(true);
    expect(LA.authenticateAsync).not.toHaveBeenCalled();
  });

  it('locking closes the window', async () => {
    await confirmIdentity('owner', 'x');
    useSession.setState({ status: 'signedIn' });
    useSession.getState().lock();
    useSession.setState({ status: 'signedIn' });
    await confirmIdentity('owner', 'y');
    expect(LA.authenticateAsync).toHaveBeenCalledTimes(2);
  });
});
