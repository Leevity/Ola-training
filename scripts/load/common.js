/* global __ENV */

import http from 'k6/http';
import { check } from 'k6';

export const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:4180').replace(/\/$/, '');
export const ORIGIN = __ENV.ORIGIN || BASE_URL;
export const EMAIL = __ENV.E2E_EMAIL || 'learner@ola.local';
export const PASSWORD = __ENV.E2E_PASSWORD || 'p74xYO1jW4MSqEHUes6kTMoLyo';

export function login() {
  const response = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({ email: EMAIL, password: PASSWORD }),
    {
      headers: { 'content-type': 'application/json', origin: ORIGIN },
    },
  );
  check(response, { 'login succeeds': (r) => r.status === 200 });
  let value;
  try {
    value = response.json();
  } catch {
    return { csrf: '', context: '' };
  }
  const user = me();
  return {
    csrf: value.csrf || '',
    context: user?.user ? `${user.user.id}:${user.user.tenantId}:${user.user.memberId}` : '',
  };
}

export function me() {
  const response = http.get(`${BASE_URL}/api/auth/me`, { headers: { origin: ORIGIN } });
  check(response, { 'identity succeeds': (r) => r.status === 200 });
  return response.json();
}

export function apiGet(path, session) {
  return http.get(`${BASE_URL}/api${path}`, {
    headers: {
      origin: ORIGIN,
      ...(session?.context ? { 'x-ola-context': session.context } : {}),
      ...(session?.csrf ? { 'x-csrf-token': session.csrf } : {}),
    },
  });
}

export function apiPost(path, body, session) {
  return http.post(`${BASE_URL}/api${path}`, JSON.stringify(body), {
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      ...(session?.context ? { 'x-ola-context': session.context } : {}),
      ...(session?.csrf ? { 'x-csrf-token': session.csrf } : {}),
    },
  });
}
