/** Password hashing seam: the mock (scrypt, in the app) and the API (Argon2id, native) implement it. Type only. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}
