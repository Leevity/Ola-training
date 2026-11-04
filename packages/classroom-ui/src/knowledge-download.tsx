import { useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';

/**
 * Download button for course material.
 *
 * Fetching and delivering the file differs per app (the H5 build may hand the
 * request to a native host), so the caller injects `run`; the busy state, the
 * disabled button and the inline error are the same everywhere.
 */
export function KnowledgeDownload({
  label = '下载引用原文件',
  className,
  run,
  fallbackError = '下载未完成，请重试。',
  errorHint = '',
  describeError,
}: {
  label?: string;
  className?: string;
  run: () => Promise<void>;
  fallbackError?: string;
  errorHint?: string;
  describeError?: (error: unknown) => string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const message = (e: unknown) =>
    describeError?.(e) || (e instanceof Error && e.message ? e.message : fallbackError);
  return (
    <div className="download-resource">
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            await run();
          } catch (e) {
            setError(message(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Loader2 size={16} className="spin" /> : <FileText size={16} />}
        <span>{busy ? '正在准备下载…' : label}</span>
      </button>
      {error && (
        <p role="alert" className="download-error">
          {error}
          {errorHint}
        </p>
      )}
    </div>
  );
}
