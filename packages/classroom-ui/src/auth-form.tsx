import { useCallback, useEffect, useRef, useState } from 'react';
export { TotpQrCode, encodeQrMatrix } from './qr-svg';

export type AuthSubmitState = {
  busy: boolean;
  error: string;
  submit: (event?: { preventDefault(): void }) => Promise<void>;
};

/**
 * 登录闸门表单的唯一提交流程：阻止默认行为、拦下重复提交、先跑客户端校验，
 * 只在服务端调用成功后才交给调用方收尾（三端收尾都是回到登录/刷新会话）。
 *
 * 三份副本此前各自抄了一遍这套 `busy/error/try/catch/finally`，其中只有管理端
 * 写了重复提交保护，另外两端可以在请求飞行中被连点。规则收到这里，分化就不可能再发生。
 * 回调存在 ref 上，因此调用方可以直接传内联箭头函数而不导致 `submit` 每轮重建。
 */
export function useAuthSubmit(options: {
  run: () => Promise<unknown>;
  onDone?: () => void;
  validate?: () => string;
}): AuthSubmitState {
  const latest = useRef(options);
  latest.current = options;
  const busy = useRef(false);
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = useCallback(async (event?: { preventDefault(): void }) => {
    event?.preventDefault();
    if (busy.current) return;
    const { run, onDone, validate } = latest.current;
    const message = validate?.() ?? '';
    if (message) {
      setError(message);
      return;
    }
    busy.current = true;
    setBusy(true);
    setError('');
    try {
      await run();
      onDone?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
      setBusy(false);
    }
  }, []);
  return { busy: isBusy, error, submit };
}

export type LoadState<T> = { data: T | null; loading: boolean; error: string };

/**
 * 一次性令牌对应信息的加载状态（邀请核对页用）。
 *
 * 三端原先把请求写在 `useState(() => { void api… })` 的初值函数里，那是把副作用塞进渲染：
 * StrictMode 下初值函数会被执行两次，同一枚令牌请求发两遍，卸载之后还可能继续 setState。
 * 这里改用 `useEffect` + 取消标记，令牌变化时重新拉取，卸载后不再写状态。
 */
export function useLoadInfo<T>(token: string, load: (token: string) => Promise<T>): LoadState<T> {
  const loader = useRef(load);
  loader.current = load;
  const [state, setState] = useState<LoadState<T>>({ data: null, loading: true, error: '' });
  useEffect(() => {
    let alive = true;
    setState({ data: null, loading: true, error: '' });
    loader.current(token).then(
      (data) => alive && setState({ data, loading: false, error: '' }),
      (e: unknown) =>
        alive && setState({ data: null, loading: false, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      alive = false;
    };
  }, [token]);
  return state;
}

/**
 * 复制到剪贴板的一次性反馈。写入失败不假装成功（`copied` 保持 false），
 * 并在 `resetMs` 后自动收起「已复制」提示。
 */
export function useCopy(resetMs = 2000) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = useCallback(
    async (value: string) => {
      // 只有写入失败才回退：`clipboard` 不存在时读属性也会抛，一并落进 catch。
      let ok = true;
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        ok = false;
      }
      setCopied(ok);
      if (timer.current) clearTimeout(timer.current);
      if (ok) timer.current = setTimeout(() => setCopied(false), resetMs);
      return ok;
    },
    [resetMs],
  );
  return { copied, copy };
}
