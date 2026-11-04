import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, RefreshCw, X } from 'lucide-react';

/**
 * Primitives shared by the PC learner and the H5 app.
 *
 * The two apps keep their own layouts, but loading/empty/error/modal/progress
 * behaviour must be identical, so it lives here instead of being re-implemented
 * twice. Styling differences are passed in as `className` so each app keeps its
 * own CSS.
 */
export function Loading({
  text = '正在加载学习内容',
  className = 'state-panel',
}: {
  text?: string;
  className?: string;
}) {
  return (
    <div className={className} role="status">
      <Loader2 className="spin" size={28} />
      <strong>{text}</strong>
      <p>请稍候</p>
    </div>
  );
}

export function Empty({
  title,
  hint,
  action,
  onAction,
  className = 'state-panel',
  actionClassName = 'btn',
  actionIcon = <ArrowRight size={16} />,
  iconSize = 36,
}: {
  title: string;
  hint: string;
  action?: string;
  onAction?: () => void;
  className?: string;
  actionClassName?: string;
  actionIcon?: ReactNode;
  iconSize?: number;
}) {
  return (
    <div className={className}>
      <CheckCircle2 size={iconSize} />
      <strong>{title}</strong>
      <p>{hint}</p>
      {action && (
        <button className={actionClassName || undefined} onClick={onAction}>
          {action}
          {actionIcon}
        </button>
      )}
    </div>
  );
}

export function ErrorState({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="state-panel error-state" role="alert">
      <strong>暂时无法加载</strong>
      <p>{message}</p>
      <button className="btn" onClick={retry}>
        <RefreshCw size={16} />
        重新加载
      </button>
    </div>
  );
}

export function Progress({ value, className = '' }: { value: number; className?: string }) {
  return (
    <div
      className={`progress ${className}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <i style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}

export function PageTitle({
  title,
  description,
  children,
  back,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  back?: () => void;
}) {
  return (
    <div className="page-title">
      <div>
        {back && (
          <button className="back-link" onClick={back}>
            <ArrowLeft size={15} />
            返回
          </button>
        )}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      <div className="title-actions">{children}</div>
    </div>
  );
}

/** Modal with focus trapping, Escape to close and focus restored to the opener. */
export function Modal({
  title,
  children,
  onClose,
  footer,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement;
    const firstControl = ref.current?.querySelector<HTMLElement>(
      'button:not(:disabled),input,textarea,select,a[href]',
    );
    if (firstControl) firstControl.focus();
    else ref.current?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key === 'Tab') {
        const nodes = ref.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input,textarea,select,a[href]',
        );
        if (!nodes?.length) return;
        const first = nodes[0],
          last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handler);
    return () => {
      document.removeEventListener('keydown', handler);
      before?.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <header>
          <h2>{title}</h2>
          <button className="icon-btn" aria-label="关闭弹窗" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

/** Course cover that falls back to the seeded illustration when the image is gone. */
export function Cover({
  src,
  fallback = '/assets/course-prompting.webp',
}: {
  src: string;
  fallback?: string;
}) {
  return (
    <div className="cover">
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={(e) => {
          if (!e.currentTarget.src.endsWith(fallback)) e.currentTarget.src = fallback;
        }}
      />
    </div>
  );
}
