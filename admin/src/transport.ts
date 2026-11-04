import { sessionContext } from '../../shared/session-context.ts';
type Identity = { id: string; tenantId: string; memberId: string };
/**
 * 尚未建立会话也能调用的管理端接口：登录第一步之外的两种登录方式、找回/重置密码、邀请链接。
 * 少了这份白名单，这些请求会在发出去之前就被本地的 `SESSION_REQUIRED` 拦掉。
 * 只按精确路径或固定前缀匹配，不要用 `startsWith('/auth/')` 一把梭。
 */
// /accounts/me 用来确认登录态，必须在拿到身份上下文之前就能发出去。
const ANONYMOUS = new Set([
  '/auth/me',
  '/auth/login',
  '/auth/login/totp',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/accounts/register',
  '/accounts/me',
]);
const anonymous = (path: string) => ANONYMOUS.has(path) || path.startsWith('/auth/invites/');
/** 浏览器报告的离线状态；只拦写操作，真实可达性仍以请求结果为准。 */
const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const OFFLINE_MESSAGE =
  '网络已断开，恢复连接后才能保存。网络恢复后请重新提交，未确认保存成功前请勿关闭页面。';
export class ApiError extends Error {
  public status: number;
  public code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export class AdminTransport {
  csrf = '';
  context = '';
  private epoch = 0;
  private fetcher: typeof fetch;
  private onExpired: () => void;
  constructor(
    options: { fetch?: typeof fetch; onExpired: () => void },
    initial?: { csrf: string; context: string },
  ) {
    this.fetcher = options.fetch || ((input, init) => fetch(input, init));
    this.onExpired = options.onExpired;
    if (initial) {
      this.csrf = initial.csrf;
      this.context = initial.context;
    }
  }
  setSession(user: Identity, csrf: string) {
    this.epoch++;
    this.context = sessionContext(user);
    this.csrf = csrf;
  }
  clear() {
    this.epoch++;
    this.csrf = '';
    this.context = '';
  }
  async request<T>(
    path: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = {},
    raw = false,
  ): Promise<T> {
    // 离线时不发写请求：否则界面要等浏览器超时才报错，用户容易以为已经保存。
    if (!['GET', 'HEAD'].includes(method) && offline()) throw new ApiError(OFFLINE_MESSAGE, 0, 'OFFLINE');
    const anonymousPath = anonymous(path);
    if (!this.context && !anonymousPath)
      throw new ApiError('页面尚未确认登录身份，请刷新后重试', 403, 'SESSION_REQUIRED');
    const context = this.context,
      epoch = this.epoch,
      multipart = body instanceof FormData;
    const payload = body === undefined ? undefined : multipart ? body : JSON.stringify(body);
    const send = () =>
      this.fetcher('/api' + path, {
        method,
        credentials: 'same-origin',
        headers: {
          ...(!['GET', 'HEAD'].includes(method) ? { 'x-csrf-token': this.csrf } : {}),
          ...(payload !== undefined && !multipart ? { 'content-type': 'application/json' } : {}),
          ...headers,
          ...(context && !anonymousPath ? { 'x-ola-context': context } : {}),
        },
        ...(payload === undefined ? {} : { body: payload }),
      });
    const read = (r: Response) => (r.ok && raw ? r.blob() : r.json().catch(() => null));
    let response = await send(),
      value = await read(response);
    if (response.status === 403 && value?.error?.code === 'CSRF_REFUSED' && context) {
      // Only this explicit pre-handler rejection proves the mutation never ran.
      const fresh = await this.fetcher('/api/auth/me', { credentials: 'same-origin' });
      const identity = await fresh.json().catch(() => null);
      if (this.epoch !== epoch) throw new ApiError('会话已更新，请重新打开操作页面', 403, 'SESSION_CHANGED');
      if (!fresh.ok) {
        if (fresh.status === 401) {
          this.clear();
          this.onExpired();
        }
        throw new ApiError(
          identity?.error?.message || '会话恢复失败，请重试',
          fresh.status,
          identity?.error?.code || 'REQUEST_FAILED',
        );
      }
      if (!identity?.user || !identity.csrf || sessionContext(identity.user) !== context) {
        this.clear();
        this.onExpired();
        throw new ApiError('登录身份或企业已变化，请重新登录', 403, 'SESSION_CHANGED');
      }
      this.csrf = identity.csrf;
      response = await send();
      value = await read(response);
    }
    if (!response.ok) {
      if (
        this.epoch === epoch &&
        ((response.status === 401 && path !== '/auth/login') || value?.error?.code === 'SESSION_CHANGED')
      ) {
        this.clear();
        this.onExpired();
      }
      throw new ApiError(
        value?.error?.message || `请求失败（${response.status}）`,
        response.status,
        value?.error?.code || 'REQUEST_FAILED',
      );
    }
    return value as T;
  }
}
