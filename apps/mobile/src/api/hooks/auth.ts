import {
  type ChangePasswordBody,
  type ChangePasswordResponse,
  type RegisterResponse,
  type ResetResponse,
  type VerifyResponse,
  changePasswordResponseSchema,
  registerResponseSchema,
  resetResponseSchema,
  verifyResponseSchema,
} from '@tonnage/shared';
import { useMutation } from '@tanstack/react-query';
import type { ZodType } from 'zod';
import { useSession } from '../../auth/session';
import { deviceName } from '../../auth/unlock/deviceName';
import { api } from '../client';

/**
 * Email sign-in (TON-65): register, verify the email, resend, log in, forgot, reset and change the
 * password. The first six are public (no token); each names this phone (`deviceId`, and its name
 * where the route keeps one for Signed-in phones), filled in here so screens pass only what was typed.
 * Change password is a person route and is signed with the session.
 */

async function thisPhone() {
  return { deviceId: await useSession.getState().ensureDeviceId() };
}

async function thisNamedPhone() {
  const name = deviceName();
  return { ...(await thisPhone()), ...(name ? { deviceName: name } : {}) };
}

function publicPost<B, T>(path: string, schema: ZodType<T>, named: boolean) {
  return async (body: B): Promise<T> =>
    api(path, {
      method: 'POST',
      auth: false,
      body: { ...body, ...(named ? await thisNamedPhone() : await thisPhone()) },
      schema,
    });
}

export interface RegisterFields {
  name: string;
  email: string;
  mobile: string;
  password: string;
}

/** `POST /v1/auth/register`: always answers the same; the code (or a "you have an account" email) is mailed. */
export function useRegister() {
  return useMutation<RegisterResponse, Error, RegisterFields>({
    mutationFn: publicPost('/v1/auth/register', registerResponseSchema, false),
  });
}

/** `POST /v1/auth/verify-email`: the code from the email; signs this phone in as the person. */
export function useVerifyEmail() {
  return useMutation<VerifyResponse, Error, { email: string; code: string }>({
    mutationFn: publicPost('/v1/auth/verify-email', verifyResponseSchema, true),
  });
}

/** `POST /v1/auth/verify-email/resend`. */
export function useResendCode() {
  return useMutation<RegisterResponse, Error, { email: string }>({
    mutationFn: publicPost('/v1/auth/verify-email/resend', registerResponseSchema, false),
  });
}

/** `POST /v1/auth/login`. */
export function useLogin() {
  return useMutation<VerifyResponse, Error, { email: string; password: string }>({
    mutationFn: publicPost('/v1/auth/login', verifyResponseSchema, true),
  });
}

/** `POST /v1/auth/password/forgot`: always answers the same, whether or not the email has an account. */
export function useForgotPassword() {
  return useMutation<RegisterResponse, Error, { email: string }>({
    mutationFn: publicPost('/v1/auth/password/forgot', registerResponseSchema, false),
  });
}

/** `POST /v1/auth/password/reset`: signs this phone in and every other phone out. */
export function useResetPassword() {
  return useMutation<ResetResponse, Error, { email: string; code: string; newPassword: string }>({
    mutationFn: publicPost('/v1/auth/password/reset', resetResponseSchema, true),
  });
}

/** `POST /v1/auth/password/change` (signed in): signs every other phone out. */
export function useChangePassword() {
  return useMutation<ChangePasswordResponse, Error, ChangePasswordBody>({
    mutationFn: (body) =>
      api('/v1/auth/password/change', {
        method: 'POST',
        body,
        schema: changePasswordResponseSchema,
      }),
  });
}
