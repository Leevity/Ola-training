import { randomId } from '../../shared/random-id.ts';
import {
  parseBatchQuestions,
  SAMPLE_QUESTION_TEMPLATE,
  type ImportedQuestion,
} from '../../shared/question-import.ts';
import { useEffect, useState } from 'react';
import { FileUp, Plus, RefreshCw, Sparkles } from 'lucide-react';
import * as api from './api';
import type { Knowledge } from './domain';
import { Field, Empty } from './ui';

const labels = {
  single: '单选题',
  multiple: '多选题',
  boolean: '判断题',
  fill: '填空题',
  text: '问答题',
};

export function QuestionBatchAiTools({
  courseId,
  knowledge = [],
  disabled = false,
  onSaveBatch,
  onGenerate,
  onImported,
}: {
  courseId: string;
  knowledge?: Pick<Knowledge, 'id' | 'name' | 'status'>[];
  disabled?: boolean;
  onSaveBatch: (questions: api.ExamQuestion[]) => Promise<void>;
  onGenerate: (input: {
    knowledgeIds: string[];
    singleCount: number;
    multipleCount: number;
    booleanCount: number;
    textCount: number;
    requirement?: string;
  }) => Promise<{ model: string; items: api.ExamQuestion[] }>;
  onImported: (message: string) => Promise<void>;
}) {
  const [tool, setTool] = useState<'none' | 'import' | 'ai'>('none');
  const [rawText, setRawText] = useState('');
  const [preview, setPreview] = useState<api.ExamQuestion[]>([]);
  const [knowledgeIds, setKnowledgeIds] = useState<string[]>([]);
  const [counts, setCounts] = useState({ singleCount: 2, multipleCount: 1, booleanCount: 1, textCount: 1 });
  const [requirement, setRequirement] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const readyDocs = knowledge.filter((k) => k.status === 'ready');
  const previewPoints = preview.reduce((s, q) => s + q.points, 0);

  const commitPreview = async (sourceLabel: string) => {
    if (!preview.length || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSaveBatch(preview);
      const count = preview.length;
      setPreview([]);
      setRawText('');
      setTool('none');
      await onImported(`已通过${sourceLabel}写入 ${count} 道试题（共 ${previewPoints} 分）。`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="button"
          disabled={disabled || busy}
          onClick={() => {
            setError('');
            setPreview([]);
            setTool(tool === 'import' ? 'none' : 'import');
          }}
        >
          <FileUp size={16} /> 批量导入（文本 / CSV）
        </button>
        <button
          type="button"
          className="button"
          disabled={disabled || busy}
          onClick={() => {
            setError('');
            setPreview([]);
            setTool(tool === 'ai' ? 'none' : 'ai');
          }}
        >
          <Sparkles size={16} /> AI 智能出题（自动凑 100 分）
        </button>
      </div>

      {tool !== 'none' && (
        <section className="notice" style={{ marginTop: 12 }}>
          {error && (
            <div role="alert" className="error-message">
              {error}
            </div>
          )}

          {tool === 'import' && (
            <>
              <div className="section-heading">
                <div>
                  <h4>批量导入试题</h4>
                  <p className="muted">
                    支持结构化文本块（如 <code>[单选|20分] 题干</code>）或 CSV 表格（
                    <code>题型,题干,选项,答案,分值,解析</code>）；未标分值时自动均分凑满 100 分。
                  </p>
                </div>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    setRawText(SAMPLE_QUESTION_TEMPLATE);
                    setError('');
                  }}
                >
                  填入示例模板
                </button>
              </div>
              <Field label="粘贴试题文本或 CSV 内容">
                <textarea
                  rows={8}
                  value={rawText}
                  disabled={busy}
                  placeholder="点击右上角「填入示例模板」查看标准格式"
                  onChange={(e) => {
                    setRawText(e.target.value);
                    setPreview([]);
                  }}
                />
              </Field>
              <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
                <button
                  type="button"
                  className="button"
                  disabled={busy || !rawText.trim()}
                  onClick={() => {
                    try {
                      setError('');
                      const parsed: ImportedQuestion[] = parseBatchQuestions(rawText, courseId);
                      setPreview(parsed);
                    } catch (e) {
                      setPreview([]);
                      setError((e as Error).message);
                    }
                  }}
                >
                  解析预览
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    setTool('none');
                    setPreview([]);
                  }}
                >
                  收起
                </button>
              </div>
            </>
          )}

          {tool === 'ai' && (
            <>
              <h4>AI 基于资料智能组卷</h4>
              <p className="muted">自动按设定题量生成试题与标准解析，并将总分精确配平为 100 分。</p>
              {readyDocs.length > 0 && (
                <div className="field" style={{ marginBottom: 10 }}>
                  <span>参考知识资料（可选，最多 10 份已解析文件）</span>
                  {readyDocs.map((doc) => (
                    <label className="check-row" key={doc.id}>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={knowledgeIds.includes(doc.id)}
                        onChange={(e) =>
                          setKnowledgeIds((ids) =>
                            e.target.checked ? [...ids, doc.id] : ids.filter((x) => x !== doc.id),
                          )
                        }
                      />
                      <span>{doc.name}</span>
                    </label>
                  ))}
                </div>
              )}
              <div className="form-grid">
                <Field label="单选题数">
                  <input
                    type="number"
                    min={0}
                    max={20}
                    disabled={busy}
                    value={counts.singleCount}
                    onChange={(e) => setCounts({ ...counts, singleCount: Number(e.target.value) || 0 })}
                  />
                </Field>
                <Field label="多选题数">
                  <input
                    type="number"
                    min={0}
                    max={20}
                    disabled={busy}
                    value={counts.multipleCount}
                    onChange={(e) => setCounts({ ...counts, multipleCount: Number(e.target.value) || 0 })}
                  />
                </Field>
                <Field label="判断题数">
                  <input
                    type="number"
                    min={0}
                    max={20}
                    disabled={busy}
                    value={counts.booleanCount}
                    onChange={(e) => setCounts({ ...counts, booleanCount: Number(e.target.value) || 0 })}
                  />
                </Field>
                <Field label="主观问答题数">
                  <input
                    type="number"
                    min={0}
                    max={10}
                    disabled={busy}
                    value={counts.textCount}
                    onChange={(e) => setCounts({ ...counts, textCount: Number(e.target.value) || 0 })}
                  />
                </Field>
                <Field label="考核重点说明（选填）" wide>
                  <input
                    maxLength={500}
                    disabled={busy}
                    placeholder="例如：重点考察客户异议处理话术与服务红线"
                    value={requirement}
                    onChange={(e) => setRequirement(e.target.value)}
                  />
                </Field>
              </div>
              <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
                <button
                  type="button"
                  className="button primary"
                  disabled={
                    busy ||
                    counts.singleCount + counts.multipleCount + counts.booleanCount + counts.textCount < 1
                  }
                  onClick={async () => {
                    setBusy(true);
                    setError('');
                    try {
                      const res = await onGenerate({
                        knowledgeIds: knowledgeIds.slice(0, 10),
                        ...counts,
                        requirement: requirement.trim() || undefined,
                      });
                      setPreview(res.items);
                    } catch (e) {
                      setPreview([]);
                      setError((e as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Sparkles size={16} /> {busy ? '正在生成试题…' : '生成试题预览'}
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    setTool('none');
                    setPreview([]);
                  }}
                >
                  收起
                </button>
              </div>
            </>
          )}

          {preview.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <p>
                <strong>
                  已就绪 {preview.length} 道题 · 合计 {previewPoints} 分
                </strong>
              </p>
              <div className="table-scroll" style={{ marginTop: 8, marginBottom: 10 }}>
                <table>
                  <thead>
                    <tr>
                      <th>题干</th>
                      <th>题型</th>
                      <th>答案</th>
                      <th>分值</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((q) => (
                      <tr key={q.id}>
                        <td>{q.title}</td>
                        <td>{labels[q.type]}</td>
                        <td>{q.answers.join(', ')}</td>
                        <td>{q.points}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                className="button primary"
                disabled={busy}
                onClick={() => void commitPreview(tool === 'ai' ? 'AI 智能出题' : '批量导入')}
              >
                确认写入题库（{preview.length} 题）
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export function QuestionBankPanel({
  courseId,
  saved,
  knowledge = [],
  onBusyChange,
  onDirtyChange,
}: {
  courseId: string;
  saved: boolean;
  knowledge?: Knowledge[];
  onBusyChange: (busy: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [items, setItems] = useState<api.ExamQuestion[]>([]),
    [draft, setDraft] = useState<api.ExamQuestion | null>(null),
    [creating, setCreating] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const load = async () => {
    setBusy(true);
    setError('');
    try {
      await api.bootstrap().catch(() => undefined);
      setItems((await api.questionList(courseId)).items.filter((q) => q.courseId === courseId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (saved) void load();
  }, [courseId, saved]);
  useEffect(() => {
    onBusyChange(busy);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);
  useEffect(() => {
    onDirtyChange(Boolean(draft));
    return () => onDirtyChange(false);
  }, [draft, onDirtyChange]);
  const enabled = items.filter((q) => q.active !== false),
    total = enabled.reduce((sum, q) => sum + q.points, 0);
  const save = async () => {
    if (!draft || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api.saveExamQuestion(draft, creating);
      setItems((current) =>
        [...current.filter((q) => q.id !== draft.id), draft].sort((a, b) => a.id.localeCompare(b.id)),
      );
      setDraft(null);
      setNotice('试题已保存到题库。发布课程后才进入新试卷，已有答卷不变。');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!saved) return <p className="notice">请先保存考试课程草稿，再打开题库添加试题。</p>;
  return (
    <section aria-label="考试题库">
      <div className="section-heading">
        <div>
          <h3>考试题库</h3>
          <p>
            启用 {enabled.length} 题 · 合计 {total} 分；发布要求100分。合格分数在课程内容中设置。
          </p>
        </div>
        <div className="title-actions">
          <button className="button" disabled={busy || !!draft} onClick={() => void load()}>
            <RefreshCw size={16} />
            刷新题库
          </button>
          <button
            className="button primary"
            disabled={busy || !!draft}
            onClick={() => {
              setCreating(true);
              setError('');
              setDraft({
                id: randomId(),
                courseId,
                type: 'single',
                title: '',
                options: [
                  { id: 'A', text: '' },
                  { id: 'B', text: '' },
                ],
                answers: ['A'],
                explanation: '',
                points: 20,
                active: true,
              });
            }}
          >
            <Plus size={16} />
            添加试题
          </button>
        </div>
      </div>
      {!draft && (
        <QuestionBatchAiTools
          courseId={courseId}
          knowledge={knowledge}
          disabled={busy}
          onSaveBatch={(qs) => api.batchSaveQuestions(courseId, qs).then(() => undefined)}
          onGenerate={(input) => api.generateQuestions(courseId, input)}
          onImported={async (msg) => {
            setNotice(msg);
            await load();
          }}
        />
      )}
      {error && (
        <div role="alert" className="error-message">
          {error}
        </div>
      )}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {draft ? (
        <form
          aria-label="试题编辑"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy} className="question-fieldset">
            <div className="form-grid">
              <Field label="题型">
                <select
                  value={draft.type}
                  onChange={(e) => {
                    const type = e.target.value as api.ExamQuestion['type'];
                    setDraft({
                      ...draft,
                      type,
                      options:
                        type === 'boolean'
                          ? [
                              { id: 'A', text: '正确' },
                              { id: 'B', text: '错误' },
                            ]
                          : ['single', 'multiple'].includes(type)
                            ? [
                                { id: 'A', text: '' },
                                { id: 'B', text: '' },
                              ]
                            : [],
                      answers: ['single', 'multiple', 'boolean'].includes(type) ? ['A'] : [''],
                    });
                  }}
                >
                  {Object.entries(labels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="分值">
                <input
                  type="number"
                  required
                  min={1}
                  max={100}
                  value={draft.points}
                  onChange={(e) => setDraft({ ...draft, points: Number(e.target.value) })}
                />
              </Field>
              <Field label="题干" wide>
                <textarea
                  required
                  rows={3}
                  maxLength={2000}
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </Field>
            </div>
            {['single', 'multiple', 'boolean'].includes(draft.type) ? (
              <section>
                <h4>选项与标准答案</h4>
                <p className="muted">勾选正确选项；多选题支持多个答案。</p>
                {draft.options.map((option) => (
                  <div className="question-option" key={option.id}>
                    <input
                      aria-label={`选项${option.id}为正确答案`}
                      type={draft.type === 'multiple' ? 'checkbox' : 'radio'}
                      name="correct-answer"
                      checked={draft.answers.includes(option.id)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          answers:
                            draft.type === 'multiple'
                              ? e.target.checked
                                ? [...draft.answers, option.id]
                                : draft.answers.filter((id) => id !== option.id)
                              : [option.id],
                        })
                      }
                    />
                    <Field label={`选项 ${option.id}`}>
                      <input
                        required
                        maxLength={2000}
                        value={option.text}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            options: draft.options.map((o) =>
                              o.id === option.id ? { ...o, text: e.target.value } : o,
                            ),
                          })
                        }
                      />
                    </Field>
                    {draft.type !== 'boolean' && (
                      <button
                        type="button"
                        className="button"
                        disabled={draft.options.length <= 2}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            options: draft.options.filter((o) => o.id !== option.id),
                            answers: draft.answers.filter((id) => id !== option.id),
                          })
                        }
                      >
                        移除{option.id}
                      </button>
                    )}
                  </div>
                ))}
                {draft.type !== 'boolean' && (
                  <button
                    type="button"
                    className="button"
                    disabled={draft.options.length >= 12}
                    onClick={() => {
                      const id = 'ABCDEFGHIJKL'
                        .split('')
                        .find((ch) => !draft.options.some((o) => o.id === ch))!;
                      setDraft({
                        ...draft,
                        options: [...draft.options, { id, text: '' }],
                      });
                    }}
                  >
                    添加选项
                  </button>
                )}
              </section>
            ) : (
              <Field label={draft.type === 'text' ? '参考答案 / 阅卷要点' : '标准答案'}>
                <textarea
                  required
                  maxLength={10000}
                  rows={3}
                  value={draft.answers[0] || ''}
                  onChange={(e) => setDraft({ ...draft, answers: [e.target.value] })}
                />
              </Field>
            )}
            <Field label="答案解析">
              <textarea
                rows={3}
                maxLength={10000}
                value={draft.explanation}
                onChange={(e) => setDraft({ ...draft, explanation: e.target.value })}
              />
            </Field>
            <label className="check-row">
              <input
                type="checkbox"
                checked={draft.active !== false}
                onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
              />
              启用此题，计入下一次发布的试卷
            </label>
            {draft.type === 'text' && (
              <p className="notice">问答题须人工阅卷，管理员阅卷时可使用 AI 生成参考评分与评语建议。</p>
            )}
            <div className="title-actions">
              <button type="button" className="button" onClick={() => setDraft(null)}>
                取消试题编辑
              </button>
              <button className="button primary" type="submit">
                {busy ? '正在保存…' : '保存试题'}
              </button>
            </div>
          </fieldset>
        </form>
      ) : items.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>题目</th>
                <th>题型</th>
                <th>分值</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((q) => (
                <tr key={q.id}>
                  <td>{q.title}</td>
                  <td>{labels[q.type]}</td>
                  <td>{q.points}</td>
                  <td>{q.active === false ? '停用' : '启用'}</td>
                  <td>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() => {
                        setCreating(false);
                        setError('');
                        setDraft(structuredClone(q));
                      }}
                    >
                      编辑试题
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title="暂无试题"
          hint="可手动添加、粘贴批量导入或使用 AI 智能出题凑齐 100 分后发布考试课程。"
        />
      )}
    </section>
  );
}
