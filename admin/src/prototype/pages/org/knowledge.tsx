import { useCallback, useEffect, useState } from 'react';
import { ArchiveRestore, FileText, FolderOpen, Pencil, Plus, RefreshCw, Search } from 'lucide-react';
import * as portal from '../../../portal-api';
import type { OrgKnowledgeCategory, OrgKnowledgeRow } from '../../../portal-api';
import { Empty, Modal, PageTitle, displayDate } from '../../../ui';
import { go, orgHref } from '../../../routes';
import { useNotify } from '../../shell';
import { KnowledgeStatusBadge } from '../../labels';

/** 与服务端 `mapKnowledge()` 同一套派生状态：仍在解析租约内才显示「解析中」，其余按有无正文区分。 */
const stateOf = (file: OrgKnowledgeRow): 'ready' | 'pending' | 'failed' => {
  if (file.parseError) return 'failed';
  if (file.parsing) return 'pending';
  return file.status === 'ready' || (file.textLength ?? 0) > 0 ? 'ready' : 'pending';
};

function useKnowledge(orgId: string) {
  const notify = useNotify();
  const [files, setFiles] = useState<OrgKnowledgeRow[] | null>(null);
  const [categories, setCategories] = useState<OrgKnowledgeCategory[]>([]);
  const load = useCallback(async () => {
    try {
      const [list, cats] = await Promise.all([
        portal.orgKnowledgeList(orgId, { limit: 200 }),
        portal.orgKnowledgeCategories(orgId),
      ]);
      setFiles(list.items);
      setCategories(cats.items);
    } catch (e) {
      notify(e instanceof Error ? e.message : '加载知识文件失败', true);
    }
  }, [orgId, notify]);
  useEffect(() => {
    void load();
  }, [load]);
  return { files, categories, load };
}

export function OrgKnowledge({
  orgId,
  readOnly,
  view,
}: {
  orgId: string;
  readOnly: boolean;
  view: 'files' | 'categories' | 'applications';
}) {
  if (view === 'categories') return <KnowledgeCategories orgId={orgId} readOnly={readOnly} />;
  if (view === 'applications') return <KnowledgeApplications orgId={orgId} />;
  return <KnowledgeFiles orgId={orgId} readOnly={readOnly} />;
}

function KnowledgeFiles({ orgId, readOnly }: { orgId: string; readOnly: boolean }) {
  const notify = useNotify();
  const { files, categories, load } = useKnowledge(orgId);
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<OrgKnowledgeRow | null>(null);

  const keyword = query.trim().toLowerCase();
  const rows = (files ?? []).filter(
    (entry) =>
      (!keyword || `${entry.name}${entry.category}`.toLowerCase().includes(keyword)) &&
      (!status || stateOf(entry) === status),
  );

  const act = async (run: () => Promise<unknown>, message: string) => {
    try {
      await run();
      notify(message);
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : '操作失败', true);
    }
  };

  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 知识管理"
        title="知识库"
        description={
          readOnly
            ? '组织当前不可用，知识文件仅供查看。'
            : '知识文件按组织隔离，上传后解析为文本，供课程与 AI 制课引用。'
        }
      >
        <button type="button" className="button" onClick={() => void load()}>
          <RefreshCw size={16} />
          刷新
        </button>
      </PageTitle>
      {!readOnly && (
        <section className="surface">
          <form
            className="proto-inline-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!file) return;
              setBusy(true);
              try {
                await portal.uploadOrgFile(orgId, file, category.trim() || '业务资料');
                notify('文件已上传，正在解析');
                setFile(null);
                await load();
              } catch (err) {
                notify(err instanceof Error ? err.message : '上传失败', true);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="field">
              <span>文件（PDF / Word / PPT / TXT / Markdown）</span>
              <input
                id="org-knowledge-file"
                type="file"
                accept=".pdf,.doc,.docx,.ppt,.pptx,.txt,.md"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
            <label className="field">
              <span>分类</span>
              <input
                list="org-knowledge-categories"
                placeholder="业务资料"
                maxLength={80}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
              <datalist id="org-knowledge-categories">
                {categories.map((c) => (
                  <option key={c.name} value={c.name} />
                ))}
              </datalist>
            </label>
            <button type="submit" className="button primary" disabled={busy || !file}>
              <FileText size={16} />
              上传文件
            </button>
          </form>
        </section>
      )}
      <section className="surface data-surface" style={{ marginTop: 20 }}>
        <div className="toolbar">
          <div className="search-input">
            <Search size={18} />
            <input
              aria-label="搜索知识文件"
              placeholder="搜索文件名称或分类"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              type="button"
              aria-label="定位到上传文件"
              onClick={() => document.getElementById('org-knowledge-file')?.focus()}
            >
              <Plus size={15} />
            </button>
          </div>
          <div className="toolbar-right">
            <select aria-label="按解析状态筛选" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">全部状态</option>
              <option value="ready">已解析</option>
              <option value="pending">待解析</option>
              <option value="failed">解析失败</option>
            </select>
            <span className="muted">共 {rows.length} 份文件</span>
          </div>
        </div>
        {rows.length ? (
          <div className="table-scroll">
            <table className="knowledge-table">
              <thead>
                <tr>
                  <th>文件名称</th>
                  <th>分类</th>
                  <th>大小</th>
                  <th>状态</th>
                  <th>最近更新</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((entry) => (
                  <tr key={entry.id}>
                    <td>
                      <strong>{entry.name}</strong>
                      <small>
                        {entry.pageCount
                          ? `${entry.pageCount} 页`
                          : entry.textLength
                            ? `${entry.textLength} 字`
                            : '—'}
                      </small>
                    </td>
                    <td>{entry.category || <span className="muted">未分类</span>}</td>
                    <td className="muted">{Math.max(1, Math.round(entry.size / 1024))} KB</td>
                    <td>
                      <KnowledgeStatusBadge status={stateOf(entry)} />
                      {entry.parseError && <small>{entry.parseError}</small>}
                    </td>
                    <td className="muted">{displayDate(entry.updatedAt)}</td>
                    <td>
                      <div className="row-actions">
                        {!readOnly && (
                          <>
                            <button type="button" onClick={() => setEditing(entry)}>
                              <Pencil size={14} /> 编辑
                            </button>
                            {stateOf(entry) !== 'ready' && (
                              <button
                                type="button"
                                onClick={() =>
                                  void act(() => portal.parseOrgFile(orgId, entry.id), '解析完成')
                                }
                              >
                                重新解析
                              </button>
                            )}
                            <button
                              type="button"
                              className="muted-action"
                              onClick={() =>
                                void act(() => portal.setOrgFileArchived(orgId, entry.id, true), '文件已归档')
                              }
                            >
                              归档
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={files === null ? '正在加载知识文件…' : '暂无知识文件'}
            hint="上传岗位资料、标准话术等文件，供课程引用。"
          />
        )}
      </section>
      {editing && (
        <EditKnowledgeDialog
          orgId={orgId}
          file={editing}
          categories={categories.map((c) => c.name)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </>
  );
}

function EditKnowledgeDialog({
  orgId,
  file,
  categories,
  onClose,
  onSaved,
}: {
  orgId: string;
  file: OrgKnowledgeRow;
  categories: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const notify = useNotify();
  const [name, setName] = useState(file.name);
  const [category, setCategory] = useState(file.category);
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title="编辑知识文件"
      description="改名与分类只影响组织内的检索与引用，不改变解析出的正文。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy || !name.trim() || !category.trim()}
            onClick={async () => {
              setBusy(true);
              try {
                await portal.renameOrgFile(orgId, file.id, {
                  name: name.trim(),
                  category: category.trim(),
                });
                notify('文件信息已更新');
                onSaved();
              } catch (e) {
                notify(e instanceof Error ? e.message : '保存失败', true);
              } finally {
                setBusy(false);
              }
            }}
          >
            保存
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field">
          <span>文件名称</span>
          <input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>分类</span>
          <input
            list="org-knowledge-categories-edit"
            maxLength={80}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          />
          <datalist id="org-knowledge-categories-edit">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
      </div>
    </Modal>
  );
}

function KnowledgeCategories({ orgId, readOnly }: { orgId: string; readOnly: boolean }) {
  const { files, categories, load } = useKnowledge(orgId);
  const notify = useNotify();
  const archived = (files ?? []).filter((f) => f.status === 'archived');
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 知识管理"
        title="知识分类"
        description="分类来自文件上已填写的分类值；归档后的文件不再计入，清空某分类下全部文件即视为删除该分类。"
      />
      <section className="surface data-surface">
        {categories.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>分类</th>
                  <th>文件数</th>
                  <th>已解析</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((item) => (
                  <tr key={item.name}>
                    <td>
                      <strong>{item.name}</strong>
                    </td>
                    <td>{item.files}</td>
                    <td>{item.ready}</td>
                    <td>
                      {readOnly ? (
                        <span className="muted">仅查看</span>
                      ) : (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => {
                            go(orgHref(orgId, 'knowledge/files'));
                          }}
                        >
                          查看文件
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={files === null ? '正在加载分类…' : '暂无分类'}
            hint="上传文件时填写分类，分类会自动汇总到这里。"
          />
        )}
      </section>
      {archived.length > 0 && (
        <section className="surface" style={{ marginTop: 20 }}>
          <div className="section-heading">
            <div>
              <h2>已归档文件</h2>
              <p>归档文件不参与课程引用与 AI 检索</p>
            </div>
          </div>
          <div className="audit-list">
            {archived.map((file) => (
              <div key={file.id}>
                <span className="audit-icon">
                  <FolderOpen size={16} />
                </span>
                <div>
                  <strong>{file.name}</strong>
                  <p>{file.category || '未分类'}</p>
                </div>
                {!readOnly && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() =>
                      void portal
                        .setOrgFileArchived(orgId, file.id, false)
                        .then(() => notify('文件已恢复'))
                        .then(load)
                        .catch((e: Error) => notify(e.message, true))
                    }
                  >
                    <ArchiveRestore size={14} /> 恢复
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function KnowledgeApplications({ orgId }: { orgId: string }) {
  const { files, categories, load } = useKnowledge(orgId);
  const live = (files ?? []).filter((f) => f.status !== 'archived');
  const ready = live.filter((f) => stateOf(f) === 'ready');
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 知识管理"
        title="知识应用"
        description="Ola 助手与 AI 制课只能引用「已解析」的资料；这里按分类查看可引用范围。"
      >
        <button type="button" className="button" onClick={() => void load()}>
          <RefreshCw size={16} /> 刷新
        </button>
      </PageTitle>
      <div className="stats-row scoped-stats">
        {[
          { label: '可引用文件', value: ready.length, note: '已解析且未归档' },
          { label: '待解析文件', value: live.length - ready.length, note: '解析完成后才能引用' },
        ].map((item) => (
          <div key={item.label} className="stat">
            <div>
              <span>{item.label}</span>
              <Plus size={20} />
            </div>
            <strong>{item.value}</strong>
            <p>{item.note}</p>
          </div>
        ))}
      </div>
      <section className="surface data-surface">
        {categories.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>分类</th>
                  <th>文件数</th>
                  <th>可引用</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((item) => (
                  <tr key={item.name}>
                    <td>
                      <strong>{item.name}</strong>
                    </td>
                    <td>{item.files}</td>
                    <td>{item.ready}</td>
                    <td>
                      {item.ready ? (
                        <KnowledgeStatusBadge status="ready" />
                      ) : (
                        <KnowledgeStatusBadge status="pending" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={files === null ? '正在加载知识应用…' : '暂无可引用的知识'}
            hint="先上传并解析知识文件，AI 助手才会有可引用的内容。"
          />
        )}
      </section>
    </>
  );
}
