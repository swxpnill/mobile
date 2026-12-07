import { deviceListSchema } from '@tonnage/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from '../../auth/session';
import { api } from '../client';

export const DEVICES_KEY = ['devices'] as const;

/** Settings → Security → Signed-in phones: the person's phones (`GET /v1/devices`). */
export function useDevices() {
  const identity = useSession((s) => s.identity);
  const status = useSession((s) => s.status);
  return useQuery({
    queryKey: [...DEVICES_KEY, identity],
    queryFn: () => api('/v1/devices', { schema: deviceListSchema }),
    enabled: status === 'signedIn' || status === 'person',
  });
}

/** Signs another of the person's phones out (`DELETE /v1/devices/:id`); its next refresh fails. */
export function useSignOutDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/v1/devices/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: DEVICES_KEY }),
  });
}
