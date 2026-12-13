import type { Env } from './types';

export const SESSION_COOKIE_NAME = 'dsd_session';
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
const KEY_DOMAIN_PREFIX = 'douyin-share-download:session:v1:';

const encoder = new TextEncoder();

export function getAppPassword(env: Env): string {
  return typeof env.APP_PASSWORD === 'string' ? env.APP_PASSWORD.trim() : '';
}

export function getApiToken(env: Env): string {
  return typeof env.API_TOKEN === 'string' ? env.API_TOKEN.trim() : '';
}

export function isAuthEnabled(env: Env): boolean {
  return getAppPassword(env).length > 0;
}

export function isApiTokenEnabled(env: Env): boolean {
  return getApiToken(env).length > 0;
}

export function isPublicWebAllowed(env: Env): boolean {
  return (env.ALLOW_PUBLIC_WEB || '').trim().toLowerCase() === 'true';
}

export function isWebAuthRequired(env: Env): boolean {
  return isAuthEnabled(env) || (isApiTokenEnabled(env) && !isPublicWebAllowed(env));
}

export function extractApiToken(request: Request): string | null {
  const authHeader = request.headers.get('Authorization');
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  }
  const apiKey = request.headers.get('X-API-Key');
  if (apiKey && apiKey.trim()) {
    return apiKey.trim();
  }
  return null;
}

export async function hasValidApiToken(request: Request, env: Env): Promise<boolean> {
  const expected = getApiToken(env);
  if (!expected) {
    return false;
  }
  const provided = extractApiToken(request);
  if (!provided) {
    return false;
  }
  return verifyPassword(provided, expected);
}

export async function isApiAuthorized(request: Request, env: Env, nowMs = Date.now()): Promise<boolean> {
  if (isApiTokenEnabled(env)) {
    return hasValidApiToken(request, env);
  }
  return isAuthenticated(request, env, nowMs);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importSessionKey(password: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(KEY_DOMAIN_PREFIX + password),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function verifyPassword(provided: string, expected: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const a = new Uint8Array(hashA);
  const b = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function createSessionToken(password: string, nowMs = Date.now()): Promise<string> {
  const exp = Math.floor(nowMs / 1000) + SESSION_MAX_AGE_SECONDS;
  const payload = String(exp);
  const key = await importSessionKey(password);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function verifySessionToken(
  token: string,
  password: string,
  nowMs = Date.now()
): Promise<boolean> {
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) {
    return false;
  }
  const payload = token.slice(0, dot);
  const sigPart = token.slice(dot + 1);
  if (!/^\d{1,12}$/.test(payload)) {
    return false;
  }
  const exp = Number(payload);
  if (!Number.isSafeInteger(exp) || exp <= Math.floor(nowMs / 1000)) {
    return false;
  }
  const sigBytes = fromBase64Url(sigPart);
  if (!sigBytes) {
    return false;
  }
  const key = await importSessionKey(password);
  return crypto.subtle.verify('HMAC', key, sigBytes, encoder.encode(payload));
}

export function getCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    if (trimmed.slice(0, eq) === name) {
      return trimmed.slice(eq + 1);
    }
  }
  return null;
}

export async function isAuthenticated(request: Request, env: Env, nowMs = Date.now()): Promise<boolean> {
  if (!isWebAuthRequired(env)) {
    return true;
  }
  if (await hasValidApiToken(request, env)) {
    return true;
  }
  const expectedPassword = getAppPassword(env);
  if (!expectedPassword) {
    return false;
  }
  const token = getCookieValue(request.headers.get('Cookie'), SESSION_COOKIE_NAME);
  if (!token) {
    return false;
  }
  return verifySessionToken(token, expectedPassword, nowMs);
}

export function buildSessionSetCookie(token: string, isSecure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookie(isSecure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function sanitizeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) {
    return '/';
  }
  return raw;
}
