import { type Person, type Session, personSchema, sessionSchema } from '@tonnage/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useSession } from '../../auth/session';
import { rememberSession } from '../../auth/unlock/lockInfo';
import { api } from '../client';

export const SESSION_KEY = ['session'] as const;

/**
 * `GET /v1/session`: who is signed in on this phone and where they can go (businesses by last use,
 * pending invitations). Works with a person or a business token.
 */
export function useSessionInfo() {
  const status = useSession((s) => s.status);
  const identity = useSession((s) => s.identity);
  const enabled = status === 'person' || status === 'signedIn';
  const q = useQuery<Session>({
    queryKey: [...SESSION_KEY, identity],
    queryFn: () => api('/v1/session', { schema: sessionSchema }),
    enabled,
  });
  const personId = q.data?.person.id;
  useEffect(() => {
    if (personId) useSession.getState().setPerson(personId);
  }, [personId]);
  useEffect(() => {
    // The lock rule follows the person's businesses (TON-62 PR 2): joining as city staff tightens it.
    if (q.data) void rememberSession(q.data);
  }, [q.data]);
  return q;
}

/**
 * `PATCH /v1/me/person`: the person's own mobile (a contact number, never used to sign in), copied
 * by the server to every business they are in. Refetches the session and the profile after.
 */
export function useUpdateMyMobile() {
  const qc = useQueryClient();
  return useMutation<Person, Error, { mobile: string }>({
    mutationFn: (body) => api('/v1/me/person', { method: 'PATCH', body, schema: personSchema }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SESSION_KEY });
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
}
