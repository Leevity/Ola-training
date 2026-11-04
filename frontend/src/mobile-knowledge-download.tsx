import { KnowledgeDownload as SharedKnowledgeDownload } from '@ola/classroom-ui/knowledge-download';
import * as api from '@ola/learner-client';
import { hasAppHost, requestAppDownload } from './app-bridge';

export function KnowledgeDownload({
  id,
  course,
  label = '下载引用原文件',
  className = 'text-action',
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
      fallbackError="下载未完成，请重试。"
      describeError={(e) =>
        e instanceof api.ApiError || (hasAppHost() && !(e instanceof TypeError))
          ? (e as Error).message
          : '下载未完成，请检查网络后重试。'
      }
      run={async () => {
        if (hasAppHost()) await requestAppDownload(await api.prepareKnowledgeDownload(id, course));
        else api.triggerBrowserDownload(await api.downloadKnowledge(id, course));
      }}
    />
  );
}
