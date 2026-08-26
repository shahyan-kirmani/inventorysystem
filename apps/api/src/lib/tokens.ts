import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { env } from '../config/env';
import { TokenExpiredError } from './auth-errors';

const accessSecret = new TextEncoder().encode(env.JWT_ACCESS_SECRET);

export interface AccessTokenPayload {
  sub: string;
  email: string;
  roles: string[];
  permissions: string[];
  typ: 'access';
}

/** Parses "15m" / "30d" / "3600s" into seconds. */
export function parseDuration(input: string): number {
  const match = /^(\d+)\s*([smhd])$/.exec(input.trim());
  if (!match) throw new Error(`Invalid duration: ${input}`);
  const value = Number(match[1]);
  const unit = match[2] as 's' | 'm' | 'h' | 'd';
  return value * { s: 1, m: 60, h: 3600, d: 86400 }[unit];
}

export const ACCESS_TOKEN_TTL_SECONDS = parseDuration(env.ACCESS_TOKEN_TTL);
export const REFRESH_TOKEN_TTL_SECONDS = parseDuration(env.REFRESH_TOKEN_TTL);

export async function signAccessToken(
  payload: Omit<AccessTokenPayload, 'typ'>,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ ...payload, typ: 'access' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt(now)
    .setExpirationTime(now + ACCESS_TOKEN_TTL_SECONDS)
    .setJti(randomUUID())
    .sign(accessSecret);
}

export async function verifyAccessToken(token: string): Promise<AccessTokenPayload> {
  try {
    const { payload } = await jwtVerify(token, accessSecret, { algorithms: ['HS256'] });
    if (payload.typ !== 'access') throw new TokenExpiredError('Not an access token');
    return payload as unknown as AccessTokenPayload;
  } catch (err) {
    if (err instanceof TokenExpiredError) throw err;
    throw new TokenExpiredError('Access token is invalid or expired');
  }
}

/**
 * Refresh tokens are opaque random strings, not JWTs — they must be revocable.
 * Only the SHA-256 hash is persisted.
 */
export function generateRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(48).toString('base64url');
  return { token, hash: hashRefreshToken(token) };
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newTokenFamilyId(): string {
  return randomUUID();
}
