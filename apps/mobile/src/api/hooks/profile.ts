import { type Me, type Session, type UpdateMeBody, meSchema, normalizeIndianMobile } from '@tonnage/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSession } from '../../auth/session';
import { rememberPerson } from '../../auth/unlock/storage';
import { api } from '../client';
import { ME_CACHE_KEY, ME_KEY } from './me';
import { SESSION_KEY } from './session';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Saves the signed-in person's profile (`PATCH /v1/me`). The change shows at once in the cached
 * `me` and is put back if the server refuses. After a save the other copies of the person's name
 * and mobile follow: the `/v1/session` answer (Change password, Change PIN) and the lock screen's
 * greeting kept on the phone.
 */
export function useUpdateProfile() {
  const qc = useQueryClient();
  return useMutation<Me, Error, UpdateMeBody, { prev: Me | undefined; identity: number }>({
    mutationFn: (body) => api('/v1/me', { method: 'PATCH', body, schema: meSchema }),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: ME_KEY });
      const prev = qc.getQueryData<Me>(ME_KEY);
      const identity = useSession.getState().identity;
      if (prev) {
        qc.setQueryData<Me>(ME_KEY, {
          ...prev,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.mobile !== undefined ? { mobile: normalizeIndianMobile(body.mobile) ?? body.mobile } : {}),
          // A blank designation clears it: the row reads "Add" at once, as the server will answer.
          ...(body.designation !== undefined ? { designation: body.designation?.trim() || null } : {}),
        });
      }
      return { prev, identity };
    },
    onError: (_e, _body, ctx) => {
      if (ctx?.prev && useSession.getState().identity === ctx.identity) qc.setQueryData(ME_KEY, ctx.prev);
    },
    onSuccess: (me, _body, ctx) => {
      if (ctx && useSession.getState().identity !== ctx.identity) return; // signed out or switched meanwhile
      qc.setQueryData(ME_KEY, me);
      void AsyncStorage.setItem(ME_CACHE_KEY, JSON.stringify(me)).catch(() => undefined);
      qc.setQueriesData<Session>({ queryKey: SESSION_KEY }, (s) =>
        s ? { ...s, person: { ...s.person, name: me.name, mobile: me.mobile } } : s,
      );
      void rememberPerson({ name: me.name, mobile: me.mobile }).catch(() => undefined);
    },
  });
}
