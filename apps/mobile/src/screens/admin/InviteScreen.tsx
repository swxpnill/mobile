import { zodResolver } from '@hookform/resolvers/zod';
import type { User } from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import {
  fieldErrorsFrom,
  type InviteFormInput,
  type InviteFormValues,
  inviteFormSchema,
} from '../../admin/forms';
import { ApiError } from '../../api/client';
import { useCompanies } from '../../api/hooks/companies';
import { usePlants } from '../../api/hooks/plants';
import { useInviteUser, useUsers } from '../../api/hooks/users';
import { currentIdentity } from '../../api/hooks/cache';
import { useSingleFlight, useSubmitKey } from '../../api/submitKey';
import { Button, Screen, showToast, TextField } from '../../ui';
import { TourTarget } from '../../onboarding/TourTarget';
import { useGuidedForm } from '../../onboarding/useGuidedForm';
import { MSG, messageFor } from '../messages';
import { AccessFields, BackHeader, firstTryNote, FormMessage } from './parts';

/** The saved user is the one this form describes (not a replay of an earlier, different try). */
function sameInvite(u: User, v: InviteFormValues): boolean {
  return (
    u.name === v.name &&
    (u.email ?? null) === v.email &&
    u.mobile === v.mobile &&
    u.role === v.role &&
    u.plantIds.length === v.plantIds.length &&
    u.plantIds.every((id) => v.plantIds.includes(id))
  );
}

const EMPTY: InviteFormInput = { name: '', email: '', mobile: '', role: undefined, plantIds: [] };

/**
 * Canvas "Invite user": name, email (they sign in with it, TON-65), mobile (contact only), role,
 * plant access, live permission preview.
 */
/** `guide`: the setup step in `?guide=` (TON-62 PR 3b); `team` puts the guide over this form. */
export function InviteScreen({ guide }: { guide?: string } = {}) {
  const router = useRouter();
  const { data: companies } = useCompanies();
  const { data: plants } = usePlants();
  const { data: users } = useUsers();
  const invite = useInviteUser();
  const submitKey = useSubmitKey();
  const once = useSingleFlight();
  const [formError, setFormError] = useState<string | undefined>();
  const guided = useGuidedForm('team', { requested: guide === 'team', isNew: true });

  const { control, handleSubmit, watch, setValue, setError, formState } = useForm<
    InviteFormInput,
    unknown,
    InviteFormValues
  >({
    defaultValues: EMPTY,
    mode: 'onTouched',
    resolver: zodResolver(inviteFormSchema) as unknown as Resolver<
      InviteFormInput,
      unknown,
      InviteFormValues
    >,
  });
  const [name, role, plantIds] = watch(['name', 'role', 'plantIds']);

  const submit = handleSubmit(async (v) => {
    setFormError(undefined);
    const identity = currentIdentity();
    try {
      const u = await invite.mutateAsync({ body: v, key: submitKey.key() });
      submitKey.settle();
      if (currentIdentity() !== identity) return; // signed out meanwhile: not this person's screen
      if (!sameInvite(u, v)) {
        // An earlier try whose answer was lost had already created someone: the key replayed it.
        showToast(firstTryNote(`${u.name}, ${u.email ?? v.email}`));
        router.replace(`/users/${u.id}`);
        return;
      }
      await guided.saved(() => {
        showToast(`${u.name} can join after signing in with ${u.email ?? v.email}`);
        router.back();
      });
    } catch (e) {
      submitKey.settle(e);
      if (currentIdentity() !== identity) return;
      if (e instanceof ApiError && e.code === 'EMAIL_EXISTS') {
        setError('email', { message: MSG.emailExists }, { shouldFocus: true });
        guided.fieldErrors(['email']);
      } else if (e instanceof ApiError && e.code === 'MOBILE_EXISTS') {
        setError('mobile', { message: MSG.mobileExists }, { shouldFocus: true });
        guided.fieldErrors(['mobile']);
      } else if (e instanceof ApiError && e.code === 'PLANT_RULE') {
        setError('plantIds', { message: MSG.plantRule });
        guided.fieldErrors(['plantIds']);
      } else {
        const fields = fieldErrorsFrom(e, ['name', 'email', 'mobile', 'role', 'plantIds'] as const);
        const entries = Object.entries(fields) as [keyof InviteFormInput, string][];
        if (entries.length > 0) entries.forEach(([f, m]) => setError(f, { message: m }));
        else setFormError(messageFor(e));
        guided.fieldErrors(entries.map(([f]) => f));
      }
    }
  }, (invalid) => guided.fieldErrors(Object.keys(invalid)));
  guided.register({ save: () => void once(submit) });

  return (
    <Screen
      title="Invite user"
      keyboard
      header={<BackHeader />}
      footer={
        <>
          <FormMessage>{formError}</FormMessage>
          <TourTarget id="guide.save">
            <Button
              onPress={() => void once(submit)}
              loading={formState.isSubmitting}
              disabled={!formState.isValid}
            >
              Send invite
            </Button>
          </TourTarget>
        </>
      }
    >
      <TourTarget id="invite.name">
        <Controller
          control={control}
          name="name"
          render={({ field, fieldState }) => (
            <TextField
              label="Full name"
              value={field.value}
              onChangeText={field.onChange}
              onBlur={field.onBlur}
              ref={field.ref}
              error={fieldState.error?.message}
              autoCapitalize="words"
              autoComplete="name"
              textContentType="name"
              returnKeyType="next"
              maxLength={120}
            />
          )}
        />
      </TourTarget>
      <TourTarget id="invite.email">
        <Controller
          control={control}
          name="email"
          render={({ field, fieldState }) => (
            <TextField
              label="Email"
              value={field.value}
              onChangeText={field.onChange}
              onBlur={field.onBlur}
              ref={field.ref}
              error={fieldState.error?.message}
              hint="They create their Tonnage account with this email, then see your invite."
              keyboardType="email-address"
              textContentType="emailAddress"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
              maxLength={254}
              placeholder="name@company.com"
            />
          )}
        />
      </TourTarget>
      <TourTarget id="invite.mobile">
        <Controller
          control={control}
          name="mobile"
          render={({ field, fieldState }) => (
            <TextField
              label="Mobile number"
              prefix="+91"
              value={field.value}
              onChangeText={field.onChange}
              onBlur={field.onBlur}
              ref={field.ref}
              error={fieldState.error?.message}
              hint="For calls and WhatsApp. They don’t sign in with it."
              keyboardType="phone-pad"
              textContentType="telephoneNumber"
              autoComplete="tel"
              maxLength={16}
              placeholder="98260 12345"
            />
          )}
        />
      </TourTarget>
      <AccessFields
        name={name}
        role={role}
        plantIds={plantIds}
        companies={companies}
        plants={plants}
        users={users}
        plantError={formState.errors.plantIds?.message}
        onChange={(next) => {
          setValue('role', next.role, { shouldValidate: true });
          // Plant errors appear once a plant was picked (or after a submit), not on the role tap.
          setValue('plantIds', next.plantIds, {
            shouldValidate: next.plantIds.length > 0 || formState.isSubmitted,
          });
        }}
      />
    </Screen>
  );
}
