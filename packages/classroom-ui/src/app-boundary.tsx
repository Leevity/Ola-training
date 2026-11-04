import { Component, useCallback, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, WifiOff } from 'lucide-react';

type Report = { app?: 'admin' | 'learner' | 'mobile'; route?: string };

/**
 * 三端共用的渲染异常兜底。React 的 error boundary 只能捕获渲染期异常，
 * 事件处理器与异步里的异常仍需各自 try/catch，这里不假装能兜住它们。
 *
 * 上报走匿名接口 `/api/client-error`：页面在登录前也可能崩，带会话校验只会让上报本身失败。
 * 只发消息、截断的堆栈、路由与 UA，不发正文、Cookie 与任何用户输入。
 */
export class AppBoundary extends Component<
  { children: ReactNode; app: Report['app']; route?: string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const body = JSON.stringify({
      app: this.props.app,
      route: this.props.route ?? location.hash.slice(0, 300),
      message: error.message.slice(0, 2000),
      stack: [error.stack, info.componentStack].filter(Boolean).join('\n').slice(0, 2000),
    });
    // 上报失败不能再抛：此时页面已经处于错误页，抛出去只会变成白屏。
    void fetch('/api/client-error', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body,
    }).catch(() => {});
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="app-boundary" role="alert">
        <AlertTriangle size={34} />
        <strong>页面出现异常</strong>
        <p>{this.state.error.message || '请刷新后重试；若反复出现，请联系管理员。'}</p>
        <button className="app-boundary-retry" onClick={() => location.reload()}>
          <RefreshCw size={16} />
          重新加载页面
        </button>
      </div>
    );
  }
}

/** 浏览器在线状态。`navigator.onLine` 只表示有无网络接口，真实可达性仍以请求结果为准。 */
export function useOnline() {
  // 只有明确的 `false` 才算离线：Node 与部分 WebView 里该字段是 undefined，
  // 若按真假值判断会把「未知」当成断网，把写操作全部禁用。
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    // 显式挂在 window 上：直接调用裸 `addEventListener` 在服务端渲染与 jsdom 测试里都不存在。
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

/**
 * 顶部离线提示条：断网时说明状态，恢复后调用 `onRestore` 重试当前视图的加载。
 * 只有当断网期间确实发生过一次断网才提示，避免首屏就显示一条误导性的横幅。
 */
export function OfflineBanner({
  onRestore,
  className = 'offline-banner',
}: {
  onRestore?: () => void;
  className?: string;
}) {
  const online = useOnline();
  const wasOffline = useRef(false);
  const restore = useRef(onRestore);
  restore.current = onRestore;
  useEffect(() => {
    if (!online) wasOffline.current = true;
    else if (wasOffline.current) {
      wasOffline.current = false;
      restore.current?.();
    }
  }, [online]);
  if (online) return null;
  return (
    <div className={className} role="status" aria-live="polite">
      <WifiOff size={16} />
      <span>网络已断开，正在等待恢复。恢复前无法保存修改，请勿关闭页面。</span>
    </div>
  );
}

/** 写操作按钮的离线禁用理由：禁用而不只是提示，否则用户会以为已经保存。 */
export function useOfflineGuard() {
  const online = useOnline();
  return useCallback((reason = '网络已断开，恢复连接后才能保存') => (online ? undefined : reason), [online]);
}
