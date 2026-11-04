import { useCallback, useEffect, useRef, useState } from 'react';

/** 与 `@ola/learner-client` 的 `HistoryPage` 同构；这里只约束形状，不反向依赖客户端的可执行代码。 */
export type Page<T> = {
  items: T[];
  total: number;
  limit: number;
  offset: number;
};

/**
 * 历史记录分页：首屏取一页，「加载更多」按 offset 追加。
 *
 * 工作台的 `/api/learn/overview` 只带最近 50 条，长历史必须靠这里补齐，
 * 否则第 51 条以后的记录在页面上会直接消失。
 *
 * `key` 变化即重新取第一页；`key` 为 `null` 表示当前页签不用这个列表（不发请求）。
 */
export function useHistoryPage<T>(key: string | null, load: (offset: number) => Promise<Page<T>>) {
  const [items, setItems] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(key !== null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [revision, setRevision] = useState(0);
  // 每次渲染都指向最新的闭包：切换页签后「加载更多」仍带同一份筛选条件。
  const loadRef = useRef(load);
  // 计数身份而非布尔：追加请求返回时若页签已经换过，结果直接丢弃。
  const generation = useRef(0);
  loadRef.current = load;

  useEffect(() => {
    const ticket = (generation.current += 1);
    setItems([]);
    setTotal(0);
    setError('');
    setLoadingMore(false);
    if (key === null) {
      setLoading(false);
      return;
    }
    setLoading(true);
    loadRef.current(0).then(
      (page) => {
        if (ticket !== generation.current) return;
        setItems(page.items);
        setTotal(page.total);
        setLoading(false);
      },
      (reason: Error) => {
        if (ticket !== generation.current) return;
        setError(reason.message);
        setLoading(false);
      },
    );
  }, [key, revision]);

  const loadMore = useCallback(() => {
    if (loading || loadingMore) return;
    const ticket = generation.current;
    setLoadingMore(true);
    setError('');
    loadRef.current(items.length).then(
      (page) => {
        if (ticket !== generation.current) return;
        setItems((previous) => [...previous, ...page.items]);
        setTotal(page.total);
        setLoadingMore(false);
      },
      (reason: Error) => {
        if (ticket !== generation.current) return;
        setError(reason.message);
        setLoadingMore(false);
      },
    );
  }, [items.length, loading, loadingMore]);

  return {
    items,
    total,
    error,
    loading,
    loadingMore,
    loadMore,
    retry: () => setRevision((value) => value + 1),
    hasMore: items.length < total,
  };
}
