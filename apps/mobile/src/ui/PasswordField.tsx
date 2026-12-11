import { type ComponentRef, forwardRef, useState } from 'react';
import { Pressable, StyleSheet, type TextInput } from 'react-native';
import { AUTH_COPY } from '../copy/auth';
import { useTheme } from '../theme/ThemeProvider';
import { Icon } from './Icon';
import { TextField, type TextFieldProps } from './TextField';

export interface PasswordFieldProps extends Omit<
  TextFieldProps,
  'secureTextEntry' | 'autoComplete' | 'textContentType' | 'trailing' | 'prefix'
> {
  /** `current-password` to sign in, `new-password` to set one (password managers offer to save it). */
  autoComplete: 'current-password' | 'new-password';
}

/**
 * A password field with the canvas eye (E1, E2, E5): hidden by default, "Show password" /
 * "Hide password" toggles it. Never capitalised or corrected, and the password is never trimmed.
 */
export const PasswordField = forwardRef<ComponentRef<typeof TextInput>, PasswordFieldProps>(
  function PasswordField({ autoComplete, ...field }, ref) {
    const { t } = useTheme();
    const [shown, setShown] = useState(false);
    return (
      <TextField
        ref={ref}
        {...field}
        secureTextEntry={!shown}
        autoComplete={autoComplete}
        textContentType={autoComplete === 'new-password' ? 'newPassword' : 'password'}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        trailing={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={shown ? AUTH_COPY.password.hide : AUTH_COPY.password.show}
            onPress={() => setShown((s) => !s)}
            hitSlop={4}
            style={styles.eye}
          >
            <Icon name={shown ? 'eyeOff' : 'eye'} size={20} color={t.tx3} />
          </Pressable>
        }
      />
    );
  },
);

const styles = StyleSheet.create({
  // 40 dp as drawn, 48 with the hit slop.
  eye: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
