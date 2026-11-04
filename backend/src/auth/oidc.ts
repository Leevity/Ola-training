import { createPublicKey, createHash, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Config } from '../config.ts';

/**
 * 最小 OIDC 客户端（授权码 + PKCE + RS256 id_token 校验）。
 * 只用 `node:crypto` 与 `node:http(s)`：依赖受限的部署环境里，手写这点比引入 SDK 更容易审计。
 * 生产环境强制 HTTPS（由调用方传入 `allowInsecure: false`），本地 fake IdP 才能用 HTTP。
 */
export type Discovery = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
};

export type IdTokenClaims = {
  iss: string;
  aud: string | string[];
  exp: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  preferred_username?: string;
  sub: string;
};

const timeout = 15000;

export type OidcOptions = { allowInsecure: boolean };

function endpoint(value: string, options: OidcOptions) {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(options.allowInsecure && url.protocol === 'http:'))
    throw new Error('身份服务必须使用 HTTPS');
  return url;
}

function httpJson(
  value: string,
  options: OidcOptions,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
) {
  return new Promise<unknown>((resolve, reject) => {
    const target = endpoint(value, options);
    const request = (target.protocol === 'https:' ? httpsRequest : httpRequest)(
      target,
      { method: init.method || 'GET', headers: init.headers, timeout },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1024 * 1024) {
            request.destroy();
            reject(new Error('身份服务响应超过限制'));
          } else chunks.push(chunk);
        });
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300)
            return reject(new Error(`身份服务返回 ${response.statusCode}：${text.slice(0, 200)}`));
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error('身份服务响应格式不正确'));
          }
        });
        response.on('error', () => reject(new Error('身份服务响应中断')));
      },
    );
    request.on('timeout', () => request.destroy(new Error('身份服务响应超时')));
    request.on('error', (error) => reject(error instanceof Error ? error : new Error('无法连接身份服务')));
    if (init.body) request.write(init.body);
    request.end();
  });
}

export async function discover(issuer: string, options: OidcOptions): Promise<Discovery> {
  const base = issuer.replace(/\/+$/, '');
  const value = (await httpJson(`${base}/.well-known/openid-configuration`, options)) as Partial<Discovery>;
  for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    const target = value[key];
    if (typeof target !== 'string') throw new Error('身份服务 discovery 文档缺少端点');
    endpoint(target, options);
  }
  return {
    issuer: value.issuer || issuer,
    authorization_endpoint: value.authorization_endpoint!,
    token_endpoint: value.token_endpoint!,
    jwks_uri: value.jwks_uri!,
  };
}

export const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

export function authorizeUrl(
  discovery: Discovery,
  input: { clientId: string; redirectUri: string; state: string; nonce: string; challenge: string },
) {
  const url = new URL(discovery.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', input.state);
  url.searchParams.set('nonce', input.nonce);
  url.searchParams.set('code_challenge', input.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export async function exchangeCode(
  discovery: Discovery,
  options: OidcOptions,
  input: { code: string; clientId: string; clientSecret: string; redirectUri: string; verifier: string },
): Promise<{ id_token: string; access_token?: string }> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    code_verifier: input.verifier,
  }).toString();
  return (await httpJson(discovery.token_endpoint, options, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': String(Buffer.byteLength(body)),
    },
    body,
  })) as { id_token: string };
}

type Jwk = { kty: string; kid?: string; n?: string; e?: string; alg?: string };

/** RS256 id_token 校验：签名 → iss → aud → exp → nonce。失败一律抛错，不静默放行。 */
export async function verifyIdToken(
  token: string,
  input: { discovery: Discovery; clientId: string; nonce: string; options: OidcOptions; jwks?: Jwk[] },
): Promise<IdTokenClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('id_token 格式不正确');
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== 'RS256') throw new Error('id_token 签名算法不受支持');
  const keys =
    input.jwks ?? ((await httpJson(input.discovery.jwks_uri, input.options)) as { keys: Jwk[] }).keys;
  const candidates = keys.filter((key) => key.kty === 'RSA' && (!header.kid || key.kid === header.kid));
  if (!candidates.length) throw new Error('身份服务未提供匹配的签名公钥');
  const signed = Buffer.from(`${headerPart}.${payloadPart}`);
  const signature = Buffer.from(signaturePart, 'base64url');
  const valid = candidates.some((jwk) => {
    try {
      const key = createPublicKey({ key: jwk as never, format: 'jwk' });
      return verify('RSA-SHA256', signed, key, signature);
    } catch {
      return false;
    }
  });
  if (!valid) throw new Error('id_token 签名校验失败');
  const claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as IdTokenClaims;
  if (claims.iss !== input.discovery.issuer) throw new Error('id_token 签发方不匹配');
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(input.clientId)) throw new Error('id_token 受众不匹配');
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 < Date.now() - 60000)
    throw new Error('id_token 已过期');
  if (claims.nonce !== input.nonce) throw new Error('id_token nonce 不匹配');
  return claims;
}

export const ssoCallbackUrl = (config: Config, tenantId: string) =>
  `${config.publicUrl}/api/auth/sso/${encodeURIComponent(tenantId)}/callback`;

/** state 只存 sha256；比较时用定长比较，避免时序差异。 */
export const stateHash = (state: string) => createHash('sha256').update(state).digest('hex');

export const sameToken = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
