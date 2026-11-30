import { type PushMessage, pushMessageSchema } from '@tonnage/shared';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { API_MODE, getMockApi } from '../api/transport';

/**
 * Where pushes come from, the one seam for push (F5 Ruling 1). Mock mode: the in-app mock's push
 * worker. Real mode (B4 Ruling 14): this phone's Expo push token and expo-notifications listeners.
 * Where there is no remote push (Expo Go) there is no token, and the list and badge keep polling.
 */
export interface PushChannel {
  /** This phone's push address, or null when push is not available. */
  token(deviceId: string): string | null;
  /** Messages for `token` only. Returns unsubscribe. */
  subscribe(token: string, onMessage: (m: PushMessage['message']) => void): () => void;
}

const messageSchema = pushMessageSchema.shape.message;

/** The Expo push token, or null where it cannot be had (Expo Go, no permission, offline). */
async function expoToken(): Promise<string | null> {
  try {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    const t = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    return t.data;
  } catch {
    return null;
  }
}

async function realChannel(): Promise<PushChannel> {
  const token = await expoToken();
  return {
    token: () => token,
    // Only this phone's pushes arrive here; anything that is not a push message is ignored.
    subscribe: (_token, onMessage) => {
      const sub = Notifications.addNotificationReceivedListener((n) => {
        const parsed = messageSchema.safeParse(n.request.content.data);
        if (parsed.success) onMessage(parsed.data);
      });
      return () => sub.remove();
    },
  };
}

let real: Promise<PushChannel> | null = null;

export async function getPushChannel(): Promise<PushChannel> {
  if (API_MODE !== 'mock') {
    // The token is resolved once per app run.
    real ??= realChannel();
    return real;
  }
  const mock = await getMockApi();
  return {
    token: (deviceId) => `mock:${deviceId}`,
    // The in-process worker hands out every phone's pushes; a real phone only receives its own.
    subscribe: (token, onMessage) => mock.controls.onPush((m) => m.token === token && onMessage(m.message)),
  };
}
