import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Building2,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  LogOut,
  Shield,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import { accountHref, go, loginHref, orgHref, platformHref } from '../routes';
import * as api from '../api';
import { usePrototype } from './store';

export type NavItem = {
  id: string;
  title: string;
  icon: LucideIcon;
  group?: string;
  href: string;
  count?: number;
};

type Notify = (text: string, error?: boolean) => void;
const NotifyContext = createContext<Notify>(() => undefined);
export const useNotify = () => useContext(NotifyContext);

/** 单组内连续项归到同一个分组；没有 `group` 的项并入上一组。侧栏据此渲染折叠组。 */
function groupNav(nav: NavItem[]) {
  const groups: { label: string | undefined; items: NavItem[] }[] = [];
  for (const item of nav) {
    const last = groups.at(-1);
    if (last && (!item.group || item.group === last.label)) last.items.push(item);
    else groups.push({ label: item.group, items: [item] });
  }
  return groups;
}

/**
 * 工作区外壳：侧栏 + 顶栏 + 内容区，复用管理端既有样式类。
 * 身份来自真实会话（`GET /api/accounts/me`），顶栏只保留个人空间/平台控制台入口与退出。
 * 侧栏分组可折叠：默认只展开当前页所在的组，避免 5 组二十多个链接把底部入口挤出视野。
 */
export function PrototypeShell({
  area,
  areaHref,
  nav,
  active,
  title,
  identityHint,
  children,
}: {
  area: string;
  areaHref: string;
  nav: NavItem[];
  active: string;
  title: string;
  identityHint?: string;
  children: ReactNode;
}) {
  const { currentUser, isPlatformAdmin, orgsOfUser, currentOrgId, enterOrg } = usePrototype();
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  const groups = useMemo(() => groupNav(nav), [nav]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [menuOpen, setMenuOpen] = useState(false);
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const manageableOrgs = useMemo(
    () => orgsOfUser.filter((org) => org.role === 'owner' || org.role === 'manager' || isPlatformAdmin),
    [orgsOfUser, isPlatformAdmin],
  );

  const notify = useCallback<Notify>((text, error = false) => setToast({ text, error }), []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const switchOrg = async (value: string) => {
    if (!value) {
      go(accountHref('organizations'));
      return;
    }
    setSwitchingOrg(true);
    try {
      await enterOrg(value);
      go(orgHref(value, 'overview'));
    } catch (e) {
      notify(e instanceof Error ? e.message : '切换组织失败', true);
    } finally {
      setSwitchingOrg(false);
    }
  };

  return (
    <NotifyContext.Provider value={notify}>
      <div className="admin-shell">
        <aside className="sidebar">
          <a className="brand" href={areaHref}>
            <span className="brand-symbol">
              <img src="/assets/ola-app-icon.png" alt="" />
            </span>
            <div>
              <strong>
                ola<span>-training</span>
              </strong>
              <small>{area}</small>
            </div>
          </a>
          <nav aria-label="原型导航">
            {groups.map(({ label, items }, index) => {
              const key = label ?? `group-${index}`;
              const current = items.some((item) => item.id === active);
              // 无标题的那一组（如个人空间的第一个分组、组织概览）不折叠，保证入口始终可见。
              const collapsible = Boolean(label) && !current;
              const open = !collapsible || !collapsed[key];
              const render = (item: NavItem) => {
                const { id, title: itemTitle, icon: Icon, href, count } = item;
                return (
                  <a
                    key={id}
                    href={href}
                    aria-label={itemTitle}
                    className={active === id ? 'active' : ''}
                    aria-current={active === id ? 'page' : undefined}
                  >
                    <Icon size={18} />
                    <span>{itemTitle}</span>
                    {typeof count === 'number' && count > 0 && <small>{count}</small>}
                  </a>
                );
              };
              if (!label) return <div key={key}>{items.map(render)}</div>;
              return (
                <div key={key}>
                  <button
                    type="button"
                    className="nav-group collapsible"
                    aria-expanded={open}
                    onClick={() => setCollapsed((state) => ({ ...state, [key]: !state[key] }))}
                  >
                    <span>{label}</span>
                    <ChevronDown size={14} />
                  </button>
                  {open && items.map(render)}
                </div>
              );
            })}
          </nav>
          <div className="sidebar-bottom">
            <div className="connection-state">
              <span />
              已连接服务
            </div>
          </div>
        </aside>
        <div className="main-shell">
          <header className="topbar">
            <div className="breadcrumb">
              {area} <span>/</span>
              <strong>{title}</strong>
            </div>
            <div className="topbar-tools">
              {manageableOrgs.length > 0 && (
                <label className="proto-org-switcher">
                  <Building2 size={15} />
                  <select
                    aria-label="快速切换组织"
                    disabled={switchingOrg}
                    value={currentOrgId ?? ''}
                    onChange={(e) => void switchOrg(e.target.value)}
                  >
                    <option value="">个人空间 · 全部组织</option>
                    {manageableOrgs.map((org) => (
                      <option key={org.id} value={org.id}>
                        {org.shortName || org.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} />
                </label>
              )}
              <span className="topbar-divider" />
              <div className="proto-account-menu" ref={menuRef}>
                <button
                  type="button"
                  className="account proto-account-trigger"
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  aria-label={`当前账号：${currentUser.name}`}
                  onClick={() => setMenuOpen((open) => !open)}
                >
                  <img src="/assets/default-avatar.webp" alt="" />
                  <span>
                    {currentUser.name}
                    <small>{identityHint ?? currentUser.email}</small>
                  </span>
                  <ChevronDown size={14} className={menuOpen ? 'rotated' : ''} />
                </button>
                {menuOpen && (
                  <div className="proto-account-popover" role="menu">
                    <div className="proto-account-popover-head">
                      <strong>{currentUser.name}</strong>
                      <small>{currentUser.email}</small>
                    </div>
                    <a role="menuitem" href={accountHref('overview')} onClick={() => setMenuOpen(false)}>
                      <UserRound size={15} />
                      个人空间
                    </a>
                    {isPlatformAdmin && (
                      <a role="menuitem" href={platformHref('dashboard')} onClick={() => setMenuOpen(false)}>
                        <Shield size={15} />
                        平台控制台
                      </a>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      onClick={() => {
                        setMenuOpen(false);
                        // 先注销会话再离开：否则登录页会被“已登录”门控立刻送回个人空间。
                        void api
                          .logout()
                          .catch(() => undefined)
                          .then(() => go(loginHref));
                      }}
                    >
                      <LogOut size={15} />
                      退出登录
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>
          <main>{children}</main>
        </div>
        {toast && (
          <div
            className={`toast ${toast.error ? 'toast-error' : ''}`}
            role={toast.error ? 'alert' : 'status'}
          >
            {toast.error ? <CircleAlert size={19} /> : <CheckCircle2 size={19} />}
            <span>{toast.text}</span>
            <button type="button" aria-label="关闭提示" onClick={() => setToast(null)}>
              <X size={15} />
            </button>
          </div>
        )}
      </div>
    </NotifyContext.Provider>
  );
}

export function DeniedPage({
  title,
  hint,
  action,
  onAction,
}: {
  title: string;
  hint: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <div className="surface proto-denied">
      <CircleAlert size={30} />
      <h2>{title}</h2>
      <p>{hint}</p>
      <button type="button" className="button primary" onClick={onAction}>
        {action}
      </button>
    </div>
  );
}
