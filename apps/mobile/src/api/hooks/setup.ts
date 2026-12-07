import { type SetupStatus, type SkippableStep, can, setupStatusSchema } from '@tonnage/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from '../../auth/session';
import { api } from '../client';
import { useMe } from './me';
import { SETUP_KEY } from './setupKey';

export { SETUP_KEY } from './setupKey';

/** `GET /v1/setup`: the owner's 7-step guide (TON-62 PR 3a). Off for every other role. */
export function useSetup() {
  const status = useSession((s) => s.status);
  const identity = useSession((s) => s.identity);
  const role = useMe().data?.role;
  return useQuery({
    queryKey: [...SETUP_KEY, identity],
    queryFn: () => api('/v1/setup', { schema: setupStatusSchema }),
    enabled: status === 'signedIn' && role !== undefined && can(role, 'settings.manage'),
  });
}

function useSetupWrite<V>(path: (v: V) => string, body: (v: V) => unknown) {
  const qc = useQueryClient();
  const identity = useSession((s) => s.identity);
  return useMutation({
    mutationFn: (v: V) => api(path(v), { method: 'POST', idempotent: true, body: body(v), schema: setupStatusSchema }),
    onSuccess: (s) => qc.setQueryData<SetupStatus>([...SETUP_KEY, identity], s),
  });
}

export const useSkipStep = () => useSetupWrite<SkippableStep>(() => '/v1/setup/skip', (step) => ({ step }));
export const useUnskipStep = () => useSetupWrite<SkippableStep>(() => '/v1/setup/unskip', (step) => ({ step }));
export const useShowSetup = () => useSetupWrite<void>(() => '/v1/setup/show', () => undefined);

/** Hides the guide at once; puts it back (and rethrows) if the server refuses or is unreachable. */
export function useDismissSetup() {
  const qc = useQueryClient();
  const identity = useSession((s) => s.identity);
  const key = [...SETUP_KEY, identity];
  return useMutation({
    mutationFn: () => api('/v1/setup/dismiss', { method: 'POST', idempotent: true, schema: setupStatusSchema }),
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<SetupStatus>(key);
      if (before) qc.setQueryData<SetupStatus>(key, { ...before, dismissed: true });
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData<SetupStatus>(key, ctx.before);
    },
    onSuccess: (s) => qc.setQueryData<SetupStatus>(key, s),
  });
}
