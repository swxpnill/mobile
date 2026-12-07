import '../src/polyfills'; // must run before anything that generates ids
import '../src/offline/backgroundSync'; // defines the background sync task before the OS may run it
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  useFonts,
} from '@expo-google-fonts/inter';
import { metaSchema } from '@tonnage/shared';
import { QueryClient, QueryClientProvider, focusManager, useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { api, needsForceUpdate } from '../src/api/client';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { useAutoLock, useScreenCaptureWhileLocked } from '../src/auth/unlock/autoLock';
import { PrivacyCover } from '../src/auth/unlock/PrivacyCover';
import { useSession } from '../src/auth/session';
import { holdSplash, shouldHoldSplash } from '../src/onboarding/splashGate';
import { WelcomeHost } from '../src/onboarding/WelcomeHost';
import { LockScreen } from '../src/screens/LockScreen';
import { LockedSync } from '../src/offline/LockedSync';
import { SetupGate } from '../src/screens/unlock/SetupGate';
import '../src/auth/unlock/lockInfo'; // remembers the lock rule at every sign-in
import { UpdateRequiredScreen } from '../src/screens/UpdateRequiredScreen';
import { ThemeProvider, useTheme } from '../src/theme/ThemeProvider';
import { WakingBanner } from '../src/ui/WakingBanner';

void SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 30_000 } },
});

// React Native has no window focus: refetch stale data when the app comes back to the foreground.
focusManager.setEventListener((setFocused) => {
  const sub = AppState.addEventListener('change', (s) => setFocused(s === 'active'));
  return () => sub.remove();
});

function AppShell({ updateRequired }: { updateRequired: boolean }) {
  const { t } = useTheme();
  const status = useSession((s) => s.status);
  useAutoLock();
  useScreenCaptureWhileLocked();

  const hasSession = useSession((s) => s.accessToken !== undefined);
  const qc = useQueryClient();
  useEffect(
    () =>
      // Nothing was fetched while locked (TON-62 PR 2): refresh everything once it opens.
      useSession.subscribe((s, prev) => {
        if (prev.status === 'locked' && (s.status === 'signedIn' || s.status === 'person')) void qc.invalidateQueries();
      }),
    [qc],
  );

  if (updateRequired) return <UpdateRequiredScreen />;
  const locked = status === 'locked';
  // A cold start shows only the lock: no screen mounts (or asks for data) before the first unlock.
  if (locked && !hasSession) {
    return (
      <View style={styles.fill}>
        <LockedSync />
        <LockScreen />
      </View>
    );
  }
  // The app stays mounted under the lock, so unlocking returns to exactly where the user was
  // (navigation and half-filled forms). While locked it is hidden from screen readers.
  return (
    <View style={styles.fill}>
      <View
        style={styles.fill}
        importantForAccessibility={locked ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={locked}
      >
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: t.bg },
            animation: 'slide_from_right',
          }}
        />
        <WakingBanner />
      </View>
      {/* Above the router so its slide-in never moves it; below the lock screen. */}
      <WelcomeHost />
      <SetupGate />
      {locked ? <LockScreen /> : null}
      <PrivacyCover />
    </View>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
  });
  const fontsDone = fontsLoaded || Boolean(fontError); // a font failure falls back to the system font
  const [themeReady, setThemeReady] = useState(false);
  const status = useSession((s) => s.status);
  const [updateRequired, setUpdateRequired] = useState(false);

  useEffect(() => {
    void useSession
      .getState()
      .init()
      .catch(() => useSession.setState({ status: 'signedOut' }));
    // Force-update check. Any failure (offline, server down) must never block the app.
    void api('/v1/meta', { auth: false, schema: metaSchema })
      .then((m) =>
        setUpdateRequired(
          needsForceUpdate(Constants.expoConfig?.version ?? '', m.minSupportedVersion),
        ),
      )
      .catch(() => undefined);
  }, []);

  const ready = fontsDone && themeReady && status !== 'loading';
  useEffect(() => {
    // Keep the splash until fonts, the stored theme and the session are all known: no flash of
    // the wrong theme and no flash of the sign-in screen for a signed-in user.
    if (!ready) return;
    // A reopened, signed-in app keeps the splash until Welcome back has drawn its first frame
    // (the same logo in the same place), so the hand-off cannot be seen. Capped in splashGate.
    if (shouldHoldSplash(useSession.getState())) holdSplash(() => SplashScreen.hideAsync());
    else void SplashScreen.hideAsync();
  }, [ready]);

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider onReady={() => setThemeReady(true)}>
          <UnitBasisProvider>
            {ready ? <AppShell updateRequired={updateRequired} /> : null}
          </UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
