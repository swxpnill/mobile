import { Redirect, Stack } from 'expo-router';
import { useSession } from '../../src/auth/session';

/**
 * Sign-up and choosing a business (TON-62, canvas 48–51): for a signed-in person. A session in a
 * business may come here too (Create a new business from Switch business); signed out → sign-in.
 */
export default function AccountLayout() {
  const status = useSession((s) => s.status);
  if (status === 'signedOut') return <Redirect href="/sign-in" />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
