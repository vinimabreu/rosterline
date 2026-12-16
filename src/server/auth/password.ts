import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

const KEY_LENGTH = 64;
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_BYTES = 256;

function derive(password: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, KEY_LENGTH, options, (error, key) => (error ? reject(error) : resolve(key))),
  );
}

/** log2 of the scrypt cost. 17 is the OWASP figure; tests lower it through the environment. */
function costLog2(): number {
  const fromEnv = Number(process.env.ROSTERLINE_SCRYPT_LOG_N);
  return Number.isInteger(fromEnv) && fromEnv >= 10 && fromEnv <= 20 ? fromEnv : 17;
}

export function checkPasswordRules(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `password must have at least ${MIN_PASSWORD_LENGTH} characters`;
  if (Buffer.byteLength(password) > MAX_PASSWORD_BYTES) return "password is too long";
  return null;
}

/** Format: scrypt$N$r$p$salt$key (salt and key in base64url). The parameters travel with the hash. */
export async function hashPassword(password: string): Promise<string> {
  const N = 2 ** costLog2();
  const r = 8;
  const p = 1;
  const salt = randomBytes(16);
  const key = await derive(password, salt, { N, r, p, maxmem: 256 * N * r });
  return ["scrypt", N, r, p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0) || N > 2 ** 20) return false;
  const salt = Buffer.from(parts[4] as string, "base64url");
  const expected = Buffer.from(parts[5] as string, "base64url");
  if (expected.length !== KEY_LENGTH || Buffer.byteLength(password) > MAX_PASSWORD_BYTES) return false;
  const actual = await derive(password, salt, { N, r, p, maxmem: 256 * N * r });
  return timingSafeEqual(actual, expected);
}

let decoy: Promise<string> | null = null;

/** Spends the same time as a real check, for logins with an unknown email. */
export async function burnPasswordCheck(password: string): Promise<false> {
  decoy ??= hashPassword(randomBytes(18).toString("base64url"));
  await verifyPassword(password, await decoy);
  return false;
}
