import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { useSessionInfo } from '../src/api/hooks/session';
import { useSession } from '../src/auth/session';
import { nextAccountRoute } from '../src/nav/accountRoute';
import { firstTab } from '../src/nav/tabs';
import { LoadingScreen } from '../src/screens/Loading';

/**
 * Entry: in a business → Home; signed out → Get started (board 47); a person without a business (TON-62) → the
 * next account screen (an invitation, Choose business, New here), or straight into their only one.
 */
export default function Index() {
  const status = useSession((s) => s.status);
  if (status === 'person') return <AccountEntry />;
  return <Redirect href={status === 'signedIn' || status === 'locked' ? '/home' : '/get-started'} />;
}

function AccountEntry() {
  const info = useSessionInfo();
  const [entered, setEntered] = useState<string | undefined>();
  const next = info.data ? nextAccountRoute(info.data) : undefined;
  const tenantId = next?.kind === 'tenant' ? next.tenantId : undefined;

  useEffect(() => {
    if (!tenantId) return;
    const role = info.data?.tenants.find((m) => m.tenantId === tenantId)?.role ?? 'owner';
    void useSession
      .getState()
      .chooseTenant(tenantId)
      .then(() => setEntered(`/${firstTab(role)}`))
      .catch(() => setEntered('/choose-business'));
  }, [tenantId, info.data]);

  if (entered) return <Redirect href={entered} />;
  if (next?.kind === 'route') return <Redirect href={next.href} />;
  return <LoadingScreen />;
}
