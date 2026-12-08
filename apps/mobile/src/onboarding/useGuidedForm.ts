import { type SetupStepKey, SKIPPABLE_STEPS, type SkippableStep, can, companySchema, setupStatusSchema } from '@tonnage/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { z } from 'zod';
import { api } from '../api/client';
import { COMPANIES_KEY } from '../api/hooks/companies';
import { useMe } from '../api/hooks/me';
import { SETUP_KEY, useSkipStep } from '../api/hooks/setup';
import { useSession } from '../auth/session';
import { messageFor } from '../screens/messages';
import { stepHref } from '../screens/setup/stepRoutes';
import { showToast } from '../ui/Toast';
import { setGuideHandlers } from './guideHandlers';
import { GUIDES, STEP_LABEL } from './guides';
import { tourStore } from './tourStore';

const isSkippable = (s: SetupStepKey): s is SkippableStep => (SKIPPABLE_STEPS as readonly string[]).includes(s);

export interface GuidedForm {
  /** This form's guide is showing. */
  active: boolean;
  /** Call on every render with the form's submit (Save & continue runs it). */
  register(h: { save(): void | Promise<void> }): void;
  /**
   * After the form saved: continues to the next step's guide (or Home when setup is complete).
   * Not guided, or the setup status cannot be read: runs `fallback` (the plain form's exit).
   */
  saved(fallback: () => void): Promise<void>;
  /** The server refused fields: reopens the card of the first one this guide knows. */
  fieldErrors(fields: readonly string[]): void;
}

/**
 * Puts a setup step's guide over its form (TON-62 PR 3b). The guide starts on mount only for the
 * owner (`settings.manage`), on a new-record form opened with `?guide=<this step>`, and ends when
 * the form goes away.
 */
export function useGuidedForm(step: SetupStepKey, o: { requested: boolean; isNew: boolean }): GuidedForm {
  const router = useRouter();
  const navigation = useNavigation();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const skipStep = useSkipStep();
  const active = tourStore((s) => s.guide?.step === step);
  const allowed = o.requested && o.isNew && !!me && can(me.role, 'settings.manage');
  const userId = me?.id;
  const save = useRef<() => void | Promise<void>>(() => undefined);

  useEffect(() => {
    if (allowed && userId && !tourStore.getState().guide) tourStore.getState().beginGuide(step, userId);
  }, [allowed, userId, step]);

  // The guide belongs to this form on screen: it ends when the form goes away, and also when
  // another screen opens over it (a tapped notification pushes one; the form stays mounted).
  const endIfMine = useCallback(() => {
    if (tourStore.getState().guide?.step !== step) return;
    tourStore.getState().endGuide();
    setGuideHandlers(null);
  }, [step]);
  useEffect(() => endIfMine, [endIfMine]);
  useEffect(() => navigation.addListener('blur', endIfMine), [navigation, endIfMine]);

  /** Ends this guide and opens the next not-done step's guide, or Home. Throws if setup can't be read. */
  const continueToNext = useCallback(async (how: 'done' | 'skipped' = 'done') => {
    tourStore.getState().endGuide();
    setGuideHandlers(null);
    const identity = useSession.getState().identity;
    const status = await qc.fetchQuery({
      queryKey: [...SETUP_KEY, identity],
      queryFn: () => api('/v1/setup', { schema: setupStatusSchema }),
      staleTime: 0,
    });
    if (status.complete || !status.next) {
      showToast("Setup done. You're ready to book orders.");
      router.navigate('/');
      return;
    }
    const list = await qc.fetchQuery({
      queryKey: COMPANIES_KEY,
      queryFn: () => api('/v1/companies', { schema: z.array(companySchema) }),
      staleTime: 0,
    });
    const firstCompanyId = list.find((c) => c.active)?.id ?? null;
    const href = stepHref(status.next, status, firstCompanyId, { guide: true });
    showToast(`${STEP_LABEL[step]} ${how}. Next: ${STEP_LABEL[status.next]}.`);
    if (href) router.replace(href);
    else router.navigate('/');
  }, [qc, router, step]);

  const register = useCallback(
    (h: { save(): void | Promise<void> }) => {
      save.current = h.save;
    },
    [],
  );

  // The layer calls the latest submit; skip only on skippable steps.
  useEffect(() => {
    if (!active) return;
    setGuideHandlers({
      save: () => save.current(),
      skip: isSkippable(step)
        ? async () => {
            try {
              await skipStep.mutateAsync(step);
              await continueToNext('skipped');
            } catch (e) {
              showToast(messageFor(e));
            }
          }
        : undefined,
    });
  }, [active, step, skipStep.mutateAsync, continueToNext]);

  const saved = useCallback(
    async (fallback: () => void) => {
      if (tourStore.getState().guide?.step !== step) return fallback();
      try {
        await continueToNext();
      } catch {
        fallback();
      }
    },
    [step, continueToNext],
  );

  const fieldErrors = useCallback(
    (fields: readonly string[]) => {
      const g = tourStore.getState().guide;
      if (g?.step !== step) return;
      const guide = GUIDES[step];
      for (const f of fields) {
        // Nested keys ("contacts.0.name") belong to their list's card.
        const target = guide.fieldTargets[f] ?? guide.fieldTargets[f.split('.')[0]!];
        const i = target ? guide.cards.findIndex((c) => c.target === target) : -1;
        if (i >= 0) return tourStore.getState().guideGo(i, guide.cards.length);
      }
    },
    [step],
  );

  return { active, register, saved, fieldErrors };
}
