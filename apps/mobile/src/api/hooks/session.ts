import { type Session, sessionSchema } from '@tonnage/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useSession } from '../../auth/session';
import { api } from '../client';

export const SESSION_KEY = ['session'] as const;

/**
 * `GET /v1/session`: who is signed in on this phone and where they can go (businesses by last use,
 * pending invitations). Works with a person or a business token.
 */
export function useSessionInfo() {
  const status = useSession((s) => s.status);
  const identity = useSession((s) => s.identity);
  const enabled = status === 'person' || status === 'signedIn' || status === 'locked';
  const q = useQuery<Session>({
    queryKey: [...SESSION_KEY, identity],
    queryFn: () => api('/v1/session', { schema: sessionSchema }),
    enabled,
  });
  const personId = q.data?.person.id;
  useEffect(() => {
    if (personId) useSession.getState().setPerson(personId);
  }, [personId]);
  return q;
}
