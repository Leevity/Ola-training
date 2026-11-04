import { KnowledgeDownload as SharedKnowledgeDownload } from '@ola/classroom-ui/knowledge-download';
import * as api from './api';

export function KnowledgeDownload({
  id,
  course,
  label = '下载引用原文件',
  className = 'text-btn',
}: {
  id: string;
  course?: { courseId: string; version: number };
  label?: string;
  className?: string;
}) {
  return (
    <SharedKnowledgeDownload
      label={label}
      className={className}
      errorHint=" 可以重新点击下载。"
      describeError={(e) => (e instanceof api.ApiError ? e.message : '下载未完成，请检查网络后重试。')}
      run={async () => api.triggerBrowserDownload(await api.downloadKnowledge(id, course))}
    />
  );
}
