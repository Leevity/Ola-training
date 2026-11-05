import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { Config } from './config.ts';
import { HttpError, bad } from './errors.ts';

export type OutboundErrorKind =
  'AUTH' | 'RATE_LIMIT' | 'UNAVAILABLE' | 'UPSTREAM' | 'TIMEOUT' | 'CONNECTION' | 'TOO_LARGE';

export type OutboundMessages = Record<OutboundErrorKind, string>;

export type OutboundInit = {
  baseUrl: string;
  path: string;
  headers: Record<string, string>;
  body: Buffer;
  /** Overrides `config.aiRequestTimeoutMs`; the whole exchange including the body must finish before it. */
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Error code prefix, e.g. `AI` → `AI_TIMEOUT`. */
  codePrefix: string;
  messages: OutboundMessages;
  label: string;
};

export type OutboundResponse = { status: number; bytes: Buffer };

const STATUS: Record<OutboundErrorKind, number> = {
  AUTH: 502,
  RATE_LIMIT: 503,
  UNAVAILABLE: 503,
  UPSTREAM: 502,
  TIMEOUT: 504,
  CONNECTION: 502,
  TOO_LARGE: 502,
};

const CODES: Record<OutboundErrorKind, string> = {
  AUTH: 'AUTH_FAILED',
  RATE_LIMIT: 'RATE_LIMITED',
  UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  UPSTREAM: 'UPSTREAM_ERROR',
  TIMEOUT: 'TIMEOUT',
  CONNECTION: 'CONNECTION_FAILED',
  TOO_LARGE: 'RESPONSE_TOO_LARGE',
};

export const aiMessages: OutboundMessages = {
  AUTH: '模型服务认证失败，请检查模型密钥及该模型的使用权限后重试。',
  RATE_LIMIT: '模型服务请求过于频繁或额度不足，请检查供应商额度，稍后手动重试。',
  UNAVAILABLE: '模型服务暂时不可用，请稍后手动重试。',
  UPSTREAM: '模型服务请求失败，请检查服务地址和模型名称。',
  TIMEOUT: '模型服务响应超时，请稍后手动重试',
  CONNECTION: '无法连接模型服务',
  TOO_LARGE: '模型响应超过限制',
};

export const voiceMessages: OutboundMessages = {
  AUTH: '语音服务认证失败，请检查语音服务密钥与模型权限。',
  RATE_LIMIT: '语音服务额度不足或请求过于频繁，请稍后重试。',
  UNAVAILABLE: '语音服务暂时不可用，请稍后重试。',
  UPSTREAM: '语音服务请求失败，请检查服务地址与模型名称。',
  TIMEOUT: '语音服务响应超时，请重试或改用键盘输入。',
  CONNECTION: '无法连接语音服务，请检查网络后重试。',
  TOO_LARGE: '语音服务响应超过限制',
};

export const outboundError = (init: OutboundInit, kind: OutboundErrorKind, detail?: string) =>
  new HttpError(STATUS[kind], `${init.codePrefix}_${CODES[kind]}`, detail ?? init.messages[kind]);

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const lower = address.toLowerCase();
  // IPv4-mapped, link-local, unique-local and multicast addresses are not public endpoints.
  return (
    isIP(address) === 6 &&
    !lower.startsWith('::') &&
    !lower.startsWith('fc') &&
    !lower.startsWith('fd') &&
    !lower.startsWith('fe') &&
    !lower.startsWith('ff')
  );
}

/** Rejects credentials, query strings, fragments and (in production) plain HTTP. */
export function validateOutboundUrl(input: string, production: boolean, label: string) {
  const url = new URL(input);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw bad(`${label}须为无账号、查询参数和片段的 HTTP(S) 地址`);
  if (production && url.protocol !== 'https:') throw bad(`生产环境${label}必须使用 HTTPS`);
  return url.toString().replace(/\/$/, '');
}

/**
 * POST over a pinned DNS address without following redirects, with a total
 * deadline and a response size cap. AI and voice share this transport so both
 * are subject to the same SSRF and resource limits.
 */
export async function postOutbound(config: Config, init: OutboundInit): Promise<OutboundResponse> {
  const base = validateOutboundUrl(init.baseUrl, config.production, init.label);
  const url = new URL(base + init.path);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  try {
    addresses = isIP(hostname)
      ? [{ address: hostname, family: isIP(hostname) }]
      : await lookup(hostname, { all: true });
  } catch {
    throw outboundError(init, 'CONNECTION', `${init.label}地址无法解析`);
  }
  if (!addresses.length || (config.production && addresses.some((a) => !publicAddress(a.address))))
    throw bad(`生产环境${init.label}必须解析为公网地址`);
  const pinned = addresses[0];
  const limit = init.maxResponseBytes ?? 2 * 1024 * 1024;
  return new Promise<OutboundResponse>((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, value?: OutboundResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value!);
    };
    // 固定解析结果再发请求：连接的目标就是刚校验过的那条地址，校验后换 IP 的 DNS 重绑定没有机会。
    // 写成 net 的 LookupFunction 而不是 as any：签名对不上会编译不过，回调参数也不再是无类型通行证。
    const lookup: LookupFunction = (_hostname, options, callback) =>
      options.all ? callback(null, [pinned]) : callback(null, pinned.address, pinned.family);
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'POST',
        headers: { ...init.headers, 'content-length': init.body.length },
        lookup,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            finish(outboundError(init, 'TOO_LARGE'));
            response.destroy();
            request.destroy();
          } else chunks.push(chunk);
        });
        response.on('error', () => finish(outboundError(init, 'CONNECTION', `${init.label}响应中断`)));
        response.on('end', () => {
          const status = response.statusCode ?? 0;
          if (status === 401 || status === 403) return finish(outboundError(init, 'AUTH'));
          if (status === 429) return finish(outboundError(init, 'RATE_LIMIT'));
          if (status >= 500) return finish(outboundError(init, 'UNAVAILABLE'));
          if (status < 200 || status >= 300)
            return finish(
              outboundError(
                init,
                'UPSTREAM',
                init.codePrefix === 'AI'
                  ? `模型服务请求失败（${status}），请检查服务地址和模型名称。`
                  : `语音服务请求失败（${status}），请检查服务地址与模型名称。`,
              ),
            );
          finish(null, { status, bytes: Buffer.concat(chunks) });
        });
      },
    );
    const timer = setTimeout(
      () => {
        finish(outboundError(init, 'TIMEOUT'));
        request.destroy();
      },
      init.timeoutMs ?? config.aiRequestTimeoutMs ?? 90000,
    );
    request.on('error', () => finish(outboundError(init, 'CONNECTION')));
    request.end(init.body);
  });
}
