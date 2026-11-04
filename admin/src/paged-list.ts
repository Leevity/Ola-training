import { useEffect, useRef, useState } from 'react';
import type { Page } from './api';

export const LIST_PAGE_SIZE = 6;
/**
 * 快照行数超过该阈值时改走服务端分页：小数据量继续用本地切片，
 * 避免打开列表就多发一次请求；大数据量则不再把整表渲染到前端。
 */
export const SERVER_PAGING_THRESHOLD = 200;

export type Paged<T> = {
  items: T[];
  total: number;
  loading: boolean;
  error: string;
  server: boolean;
  retry: () => void;
};

/**
 * 列表分页统一入口：本地快照切片与服务端分页共用一套返回结构，
 * 页面句子与分页组件无需区分数据来源。
 */
export function usePagedList<T>({
  enabled,
  snapshotTotal,
  page,
  filterKey,
  fetcher,
  localSlice,
}: {
  enabled: boolean;
  snapshotTotal: number;
  page: number;
  filterKey: string;
  fetcher: (params: { limit: number; offset: number }) => Promise<Page<T>>;
  localSlice: () => { items: T[]; total: number };
}): Paged<T> {
  const server = enabled && snapshotTotal > SERVER_PAGING_THRESHOLD;
  const [state, setState] = useState<{
    items: T[];
    total: number;
    loading: boolean;
    error: string;
  }>(() => {
    const local = localSlice();
    return { items: local.items, total: local.total, loading: false, error: '' };
  });
  const [epoch, setEpoch] = useState(0);
  const localRef = useRef(localSlice);
  localRef.current = localSlice;
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  useEffect(() => {
    if (!server) {
      const local = localRef.current();
      setState({
        items: local.items,
        total: local.total,
        loading: false,
        error: '',
      });
      return;
    }
    let active = true;
    setState((current) => ({ ...current, loading: true, error: '' }));
    fetchRef
      .current({ limit: LIST_PAGE_SIZE, offset: (page - 1) * LIST_PAGE_SIZE })
      .then((result) => {
        if (active)
          setState({
            items: result.items,
            total: result.total,
            loading: false,
            error: '',
          });
      })
      .catch((e) => {
        if (active)
          setState((current) => ({
            ...current,
            loading: false,
            error: (e as Error).message,
          }));
      });
    return () => {
      active = false;
    };
  }, [server, page, filterKey, epoch]);
  return {
    ...state,
    server,
    retry: () => setEpoch((value) => value + 1),
  };
}
