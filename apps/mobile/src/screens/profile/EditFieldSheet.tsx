import { designationSchema, displayNameSchema, formatMobile, mobileInputSchema, normalizeIndianMobile } from '@tonnage/shared';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { fieldErrorsFrom } from '../../admin/forms';
import { useUpdateProfile } from '../../api/hooks/profile';
import { useSingleFlight } from '../../api/submitKey';
import { PROFILE_COPY } from '../../copy/profile';
import { Button, showToast, TextField } from '../../ui';
import { Sheet } from '../../ui/Sheet';
import { messageFor } from '../messages';

export type ProfileField = 'name' | 'mobile' | 'designation';

const LABEL = { name: PROFILE_COPY.name, mobile: PROFILE_COPY.mobile, designation: PROFILE_COPY.designation } as const;

/** The rule a typed value breaks, or undefined when it is fine to send. */
function ruleFor(field: ProfileField, value: string): string | undefined {
  if (field === 'name') return displayNameSchema.safeParse(value).success ? undefined : PROFILE_COPY.nameRule;
  if (field === 'mobile') return mobileInputSchema.safeParse(value).success ? undefined : PROFILE_COPY.mobileRule;
  return designationSchema.safeParse(value).success ? undefined : PROFILE_COPY.designationRule;
}

/** What is stored for a typed value, to tell "unchanged" from a real edit. */
function comparable(field: ProfileField, value: string): string {
  return field === 'mobile' ? (normalizeIndianMobile(value) ?? value.trim()) : value.trim();
}

/** The mobile as typed after "+91": "98261 00012". */
export const mobileForEdit = (normalized: string) => formatMobile(normalized).replace(/^\+91\s*/, '');

/**
 * One profile field in a sheet: Save is off while unchanged, invalid or saving; the rule or the
 * server's refusal shows inside the field and the typed value stays. A saved edit taps the phone,
 * says "Saved" and closes.
 */
export function EditFieldSheet({
  field,
  initial,
  onClose,
}: {
  field: ProfileField;
  initial: string;
  onClose(): void;
}) {
  const update = useUpdateProfile();
  const once = useSingleFlight();
  const [value, setValue] = useState(initial);
  const [serverError, setServerError] = useState<string>();

  const rule = ruleFor(field, value);
  const changed = comparable(field, value) !== comparable(field, initial);
  const canSave = changed && !rule && !update.isPending;

  const send = async () => {
    if (!canSave) return;
    setServerError(undefined);
    const typed = field === 'mobile' ? value : value.trim();
    try {
      await update.mutateAsync({ [field]: typed });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
      showToast(PROFILE_COPY.saved);
      onClose();
    } catch (e) {
      setServerError(fieldErrorsFrom(e, [field])[field] ?? messageFor(e));
    }
  };

  return (
    <Sheet visible title={LABEL[field]} onClose={onClose} busy={update.isPending}>
      <TextField
        label={LABEL[field]}
        value={value}
        onChangeText={(v) => {
          setValue(v);
          setServerError(undefined);
        }}
        prefix={field === 'mobile' ? '+91' : undefined}
        keyboardType={field === 'mobile' ? 'phone-pad' : 'default'}
        autoCapitalize={field === 'mobile' ? 'none' : 'words'}
        autoFocus
        maxLength={field === 'mobile' ? 20 : 80}
        hint={field === 'mobile' ? PROFILE_COPY.mobileHint : field === 'designation' ? PROFILE_COPY.designationHint : undefined}
        error={changed ? (rule ?? serverError) : serverError}
        returnKeyType="done"
        onSubmitEditing={() => void once(send)}
      />
      <Button loading={update.isPending} disabled={!canSave} onPress={() => void once(send)}>
        {PROFILE_COPY.save}
      </Button>
    </Sheet>
  );
}
