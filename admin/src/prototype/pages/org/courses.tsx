import { useCallback, useEffect, useState } from 'react';
import {
  ArchiveRestore,
  GraduationCap,
  Mic,
  NotebookText,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import * as portal from '../../../portal-api';
import type { OrgCourseCategory, OrgProfile, OrgQuestion } from '../../../portal-api';
import { timestamp, uid, type Course, type Database, type Knowledge, type Member } from '../../../domain';
import { CourseEditor } from '../../../editors';
import { LocalAuthoringPanel } from '../../../local-authoring-panel';
import { QuestionBatchAiTools } from '../../../question-bank-panel';
import { Empty, Modal, PageTitle, displayDate } from '../../../ui';
import { go, orgHref } from '../../../routes';
import { useNotify } from '../../shell';
import { ContentStatusBadge } from '../../labels';

export type CourseView = 'list' | 'categories' | 'questions' | 'classroom' | 'training-modes';

const kindLabels: Record<Course['kind'], string> = { learn: '学习', train: '训练', exam: '考试' };

const blankCourse = (tenantId: string): Course => ({
  id: uid(),
  tenantId,
  title: '',
  summary: '',
  category: '客户服务',
  kind: 'learn',
  status: 'draft',
  cover: '/assets/course-prompting.webp',
  duration: 20,
  lessons: [],
  knowledgeIds: [],
  trainingMode: '人机训练',
  role: '',
  objective: '',
  rubric: '',
  examPass: 80,
  examMinutes: 30,
  examAttempts: 3,
  version: 1,
  updatedAt: timestamp(),
});

function useCourses(orgId: string) {
  const notify = useNotify();
  const [courses, setCourses] = useState<Course[] | null>(null);
  const load = useCallback(async () => {
    try {
      setCourses((await portal.orgCourses(orgId)).items);
    } catch (e) {
      notify(e instanceof Error ? e.message : '加载课程失败', true);
    }
  }, [orgId, notify]);
  useEffect(() => {
    void load();
  }, [load]);
  return { courses, load };
}

export function OrgCourses({
  org,
  orgId,
  readOnly,
  canManage,
  isOwner = false,
  view,
}: {
  org: OrgProfile;
  orgId: string;
  readOnly: boolean;
  canManage: boolean;
  isOwner?: boolean;
  view: CourseView;
}) {
  if (view === 'categories') return <CourseCategories orgId={orgId} />;
  if (view === 'questions') return <QuestionPool orgId={orgId} readOnly={readOnly} />;
  if (view === 'classroom') return <ClassroomEntry orgId={orgId} canManage={canManage} isOwner={isOwner} />;
  if (view === 'training-modes') return <TrainingModes orgId={orgId} courses={null} />;
  return <CourseList org={org} orgId={orgId} readOnly={readOnly} />;
}

function CourseList({ org, orgId, readOnly }: { org: OrgProfile; orgId: string; readOnly: boolean }) {
  const notify = useNotify();
  const { courses, load } = useCourses(orgId);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [editing, setEditing] = useState<Course | null>(null);
  const [editorRefs, setEditorRefs] = useState<{ knowledge: Knowledge[]; members: Member[] }>({
    knowledge: [],
    members: [],
  });
  const [seeding, setSeeding] = useState(false);

  const openEditor = async (target: Course) => {
    try {
      const [kPage, mPage] = await Promise.all([
        portal.orgKnowledgeList(orgId, { limit: 200 }),
        portal.orgMembers(orgId),
      ]);
      setEditorRefs({
        knowledge: kPage.items,
        members: mPage.items.map((m) => ({
          id: m.id,
          tenantId: orgId,
          name: m.name,
          employeeNo: m.employeeNo,
          department: m.department,
          role: m.role === 'owner' ? '企业管理员' : m.role === 'manager' ? '内容作者' : '学员',
          active: m.status === 'active',
          email: m.email ?? undefined,
        })),
      });
      setEditing(target);
    } catch (e) {
      notify(e instanceof Error ? e.message : '读取课程关联数据失败', true);
    }
  };

  const importStarter = async () => {
    if (seeding) return;
    setSeeding(true);
    try {
      const res = await portal.importOrgStarterPack(orgId);
      notify(
        res.imported
          ? `已导入 ${res.courses} 门示例课程（学/训/考）与 ${res.knowledge} 份标准知识手册`
          : '示例课程包已存在',
      );
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : '导入示例课程包失败', true);
    } finally {
      setSeeding(false);
    }
  };

  const keyword = query.trim().toLowerCase();
  const rows = (courses ?? []).filter(
    (course) =>
      (!keyword || `${course.title}${course.category}`.toLowerCase().includes(keyword)) &&
      (!kind || course.kind === kind),
  );
  const editorDb: Database = {
    schemaVersion: 1,
    tenants: [
      {
        id: org.id,
        name: org.name,
        shortName: org.shortName,
        description: org.description,
        departments: org.departments,
      },
    ],
    courses: courses ?? [],
    tasks: [],
    members: editorRefs.members,
    knowledge: editorRefs.knowledge,
    audit: [],
  };

  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 课程管理"
        title="课程库"
        description="按组织维护学习、训练与考试课程；在此直接编辑课时、AI 互动课堂、考试题库并发布冻结版本。"
      >
        {!readOnly && courses?.length === 0 && (
          <button type="button" className="button" disabled={seeding} onClick={() => void importStarter()}>
            <Sparkles size={17} />
            {seeding ? '正在导入…' : '导入示例课程包'}
          </button>
        )}
        <button type="button" className="button" onClick={() => go(orgHref(orgId, 'courses/classroom'))}>
          <Sparkles size={17} />
          AI 制课
        </button>
        <button type="button" className="button" onClick={() => void load()}>
          <RefreshCw size={17} />
          刷新
        </button>
        {!readOnly && (
          <button
            type="button"
            className="button primary"
            onClick={() => void openEditor(blankCourse(orgId))}
          >
            <Plus size={17} />
            新建课程
          </button>
        )}
      </PageTitle>
      <section className="surface data-surface">
        <div className="toolbar">
          <div className="search-input">
            <Search size={18} />
            <input
              aria-label="搜索课程"
              placeholder="搜索课程名称或分类"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="toolbar-right">
            <select aria-label="按课程类型筛选" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">全部类型</option>
              <option value="learn">学习</option>
              <option value="train">训练</option>
              <option value="exam">考试</option>
            </select>
            <span className="muted">共 {rows.length} 门课程</span>
          </div>
        </div>
        {rows.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>课程</th>
                  <th>类型</th>
                  <th>分类</th>
                  <th>课时</th>
                  <th>状态</th>
                  <th>最近更新</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((course) => (
                  <tr key={course.id}>
                    <td>
                      <strong>{course.title}</strong>
                      <small>{course.summary}</small>
                    </td>
                    <td>{kindLabels[course.kind]}</td>
                    <td>{course.category || <span className="muted">未分类</span>}</td>
                    <td className="muted">{course.lessons?.length ?? 0}</td>
                    <td>
                      <ContentStatusBadge status={course.status} />
                    </td>
                    <td className="muted">{displayDate(course.updatedAt)}</td>
                    <td>
                      <div className="row-actions">
                        {!readOnly && course.status !== 'archived' && (
                          <button type="button" onClick={() => void openEditor(course)}>
                            <Pencil size={14} /> 编辑
                          </button>
                        )}
                        {!readOnly &&
                          (course.status === 'archived' ? (
                            <button
                              type="button"
                              onClick={() =>
                                void portal
                                  .setOrgCourseArchived(orgId, course.id, false)
                                  .then(() => notify('课程已恢复为草稿'))
                                  .then(load)
                                  .catch((e: Error) => notify(e.message, true))
                              }
                            >
                              <ArchiveRestore size={14} /> 恢复
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="muted-action"
                              onClick={() =>
                                void portal
                                  .setOrgCourseArchived(orgId, course.id, true)
                                  .then(() => notify('课程已归档'))
                                  .then(load)
                                  .catch((e: Error) => notify(e.message, true))
                              }
                            >
                              归档
                            </button>
                          ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={courses === null ? '正在加载课程…' : '暂无课程'}
            hint="点击右上角「新建课程」开始创建，或点击「导入示例课程包」一键生成完整学/训/考样板。"
            action={!readOnly && courses !== null ? '新建课程' : undefined}
            onAction={!readOnly ? () => void openEditor(blankCourse(orgId)) : undefined}
          />
        )}
      </section>
      {editing && !readOnly && (
        <CourseEditor
          course={editing}
          db={editorDb}
          loadLatest={(id) => portal.orgCourse(orgId, id)}
          loadQuestions={(id) => portal.orgQuestions(orgId, { courseId: id }).then((r) => r.items)}
          onClose={() => setEditing(null)}
          onSave={async (draft, publish) => {
            const exists = (courses ?? []).some((c) => c.id === draft.id);
            await portal.saveOrgCourse(
              orgId,
              {
                ...draft,
                title: draft.title.trim(),
                summary: draft.summary.trim(),
                status: publish ? 'published' : 'draft',
                publish,
              },
              !exists,
            );
            notify(publish ? '课程已发布' : '课程草稿已保存');
            await load();
            return true;
          }}
        />
      )}
      {readOnly && <p className="muted info-line">当前组织不可用，课程仅供查看。</p>}
    </>
  );
}

function CourseCategories({ orgId }: { orgId: string }) {
  const notify = useNotify();
  const [items, setItems] = useState<OrgCourseCategory[] | null>(null);
  useEffect(() => {
    void portal
      .orgCourseCategories(orgId)
      .then((r) => setItems(r.items))
      .catch((e: Error) => notify(e.message, true));
  }, [orgId, notify]);
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 课程管理"
        title="课程分类"
        description="分类取自课程上已填写的分类值；还有课程引用时不能删除，需先把课程改到其他分类。"
      />
      <section className="surface data-surface">
        {items?.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>分类</th>
                  <th>课程数</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.name}>
                    <td>
                      <strong>{item.name}</strong>
                    </td>
                    <td>{item.courses}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={items === null ? '正在加载分类…' : '暂无课程分类'}
            hint="课程保存时填写的分类会汇总到这里。"
          />
        )}
      </section>
    </>
  );
}

function QuestionPool({ orgId, readOnly }: { orgId: string; readOnly: boolean }) {
  const notify = useNotify();
  const { courses } = useCourses(orgId);
  const exams = (courses ?? []).filter((c) => c.kind === 'exam' && c.status !== 'archived');
  const [courseId, setCourseId] = useState('');
  const [items, setItems] = useState<OrgQuestion[] | null>(null);
  const [editing, setEditing] = useState<OrgQuestion | null>(null);
  const [knowledge, setKnowledge] = useState<Knowledge[]>([]);
  const load = useCallback(async () => {
    if (!courseId) {
      setItems([]);
      return;
    }
    try {
      const [qPage, kPage] = await Promise.all([
        portal.orgQuestions(orgId, { courseId }),
        portal.orgKnowledgeList(orgId, { limit: 200 }),
      ]);
      setItems(qPage.items);
      setKnowledge(kPage.items);
    } catch (e) {
      notify(e instanceof Error ? e.message : '加载题库失败', true);
    }
  }, [orgId, courseId, notify]);
  useEffect(() => {
    void load();
  }, [load]);
  const points = (items ?? []).filter((q) => q.active !== false).reduce((sum, q) => sum + q.points, 0);

  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 课程管理"
        title="题库"
        description="试题挂在考试课程下，启用试题合计 100 分才能发布考试。"
      >
        {courseId && !readOnly && (
          <button
            type="button"
            className="button primary"
            onClick={() =>
              setEditing({
                id: cryptoId(),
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
              })
            }
          >
            <Plus size={16} /> 添加试题
          </button>
        )}
      </PageTitle>
      <section className="surface data-surface">
        <div className="toolbar">
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <span>考试课程</span>
            <select aria-label="选择考试课程" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              <option value="">请选择考试课程</option>
              {exams.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.title}
                </option>
              ))}
            </select>
          </label>
          <div className="toolbar-right">
            <span className="muted">
              启用 {items?.filter((q) => q.active !== false).length ?? 0} 题 · 合计 {points} 分
            </span>
          </div>
        </div>
        {courseId && !readOnly && (
          <div style={{ padding: '0 20px' }}>
            <QuestionBatchAiTools
              courseId={courseId}
              knowledge={knowledge}
              onSaveBatch={(qs) => portal.batchSaveOrgQuestions(orgId, courseId, qs).then(() => undefined)}
              onGenerate={(input) => portal.generateOrgQuestions(orgId, courseId, input)}
              onImported={async (msg) => {
                notify(msg);
                await load();
              }}
            />
          </div>
        )}
        {items?.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>题干</th>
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
                    <td>{q.type}</td>
                    <td>{q.points}</td>
                    <td>{q.active === false ? '已停用' : '启用'}</td>
                    <td>
                      <div className="row-actions">
                        {!readOnly && (
                          <button type="button" onClick={() => setEditing(q)}>
                            <Pencil size={14} /> 编辑
                          </button>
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
            title={!courseId ? '请选择考试课程' : items === null ? '正在加载题库…' : '这门考试还没有试题'}
            hint="先新建考试课程，再在这里录入试题；启用试题合计 100 分后才能发布。"
          />
        )}
      </section>
      {editing && (
        <QuestionDialog
          orgId={orgId}
          question={editing}
          create={!items?.some((q) => q.id === editing.id)}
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

function QuestionDialog({
  orgId,
  question,
  create,
  onClose,
  onSaved,
}: {
  orgId: string;
  question: OrgQuestion;
  create: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const notify = useNotify();
  const [draft, setDraft] = useState(question);
  const [busy, setBusy] = useState(false);
  const choice = ['single', 'multiple', 'boolean'].includes(draft.type);
  return (
    <Modal
      title={create ? '添加试题' : '编辑试题'}
      description="单选题与判断题只能有一个正确答案；分值合计 100 分后考试课程才能发布。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy || !draft.title.trim()}
            onClick={async () => {
              setBusy(true);
              try {
                await portal.saveOrgQuestion(orgId, draft, create);
                notify('试题已保存');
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
          <span>题型</span>
          <select
            value={draft.type}
            onChange={(e) => setDraft({ ...draft, type: e.target.value as OrgQuestion['type'] })}
          >
            <option value="single">单选题</option>
            <option value="multiple">多选题</option>
            <option value="boolean">判断题</option>
            <option value="fill">填空题</option>
            <option value="text">问答题</option>
          </select>
        </label>
        <label className="field">
          <span>分值</span>
          <input
            type="number"
            min={1}
            max={100}
            value={draft.points}
            onChange={(e) => setDraft({ ...draft, points: Number(e.target.value) })}
          />
        </label>
        <label className="field wide">
          <span>题干</span>
          <textarea
            rows={3}
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
        </label>
        {choice && (
          <fieldset className="question-fieldset wide">
            <legend>选项</legend>
            {draft.options.map((option) => (
              <div key={option.id} className="question-option">
                <input
                  type={draft.type === 'multiple' ? 'checkbox' : 'radio'}
                  aria-label={`选项${option.id}为正确答案`}
                  checked={draft.answers.includes(option.id)}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      answers: e.target.checked
                        ? draft.type === 'multiple'
                          ? [...draft.answers, option.id]
                          : [option.id]
                        : draft.answers.filter((a) => a !== option.id),
                    })
                  }
                />
                <label className="field">
                  <span>{option.id}</span>
                  <input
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
                </label>
              </div>
            ))}
            <button
              type="button"
              className="button"
              onClick={() =>
                setDraft({
                  ...draft,
                  options: [
                    ...draft.options,
                    { id: String.fromCharCode(65 + draft.options.length), text: '' },
                  ],
                })
              }
            >
              <Plus size={15} /> 增加选项
            </button>
          </fieldset>
        )}
        <label className="field wide">
          <span>答案解析</span>
          <textarea
            rows={2}
            value={draft.explanation}
            onChange={(e) => setDraft({ ...draft, explanation: e.target.value })}
          />
        </label>
        <label className="field wide check-row">
          <input
            type="checkbox"
            checked={draft.active !== false}
            onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
          />
          <strong>启用此题（禁用后不计入试卷分值）</strong>
        </label>
      </div>
    </Modal>
  );
}

function ClassroomEntry({
  orgId,
  canManage,
  isOwner,
}: {
  orgId: string;
  canManage: boolean;
  isOwner: boolean;
}) {
  const notify = useNotify();
  const [courses, setCourses] = useState<Course[]>([]);
  const [knowledge, setKnowledge] = useState<Knowledge[]>([]);
  const reload = useCallback(async () => {
    try {
      const [cPage, kPage] = await Promise.all([
        portal.orgCourses(orgId),
        portal.orgKnowledgeList(orgId, { limit: 200 }),
      ]);
      setCourses(cPage.items);
      setKnowledge(kPage.items);
    } catch (e) {
      notify(e instanceof Error ? e.message : '读取制课数据失败', true);
    }
  }, [orgId, notify]);
  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 课程管理"
        title="AI 课堂"
        description="从知识文件与培训需求直接生成互动课堂：审阅确认大纲 → 逐场景生成课件与随堂题 → 一键写入学习课草稿。"
      >
        {isOwner && (
          <button type="button" className="button" onClick={() => go(orgHref(orgId, 'settings/ai'))}>
            配置模型服务
          </button>
        )}
        <button type="button" className="button" onClick={() => go(orgHref(orgId, 'courses/list'))}>
          <NotebookText size={16} /> 返回课程库
        </button>
      </PageTitle>
      <section className="surface">
        {canManage ? (
          <LocalAuthoringPanel
            canConfigure={isOwner}
            courses={courses}
            knowledge={knowledge}
            onDataChange={reload}
            onBusyChange={() => undefined}
            onDirtyChange={() => undefined}
          />
        ) : (
          <Empty title="当前组织为只读状态" hint="恢复组织状态后可使用 AI 制课能力。" />
        )}
      </section>
    </>
  );
}

function TrainingModes({ orgId, courses }: { orgId: string; courses: Course[] | null }) {
  const { courses: loaded } = useCourses(orgId);
  const list = courses ?? loaded;
  const counts = new Map<string, number>();
  for (const course of list ?? []) {
    if (course.kind !== 'train') continue;
    const mode = course.trainingMode || '人机训练';
    counts.set(mode, (counts.get(mode) ?? 0) + 1);
  }
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 课程管理"
        title="训练方式"
        description="训练课程的完成方式：人机训练、跟读训练、演讲训练。课程上选择的训练方式汇总在这里。"
      />
      <section className="surface data-surface">
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>训练方式</th>
                <th>说明</th>
                <th>训练课程</th>
              </tr>
            </thead>
            <tbody>
              {[
                { name: '人机训练', note: '与 AI 学员对话', icon: Sparkles },
                { name: '跟读训练', note: '语音跟读评分', icon: Mic },
                { name: '演讲训练', note: '完整讲稿演练', icon: GraduationCap },
              ].map(({ name, note, icon: Icon }) => (
                <tr key={name}>
                  <td>
                    <strong>
                      <Icon size={14} /> {name}
                    </strong>
                  </td>
                  <td className="muted">{note}</td>
                  <td>{counts.get(name) ?? 0} 门</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="notice">训练方式的提示词模板在「系统设置 / 模型与语音」里统一配置。</div>
    </>
  );
}

/** 浏览器与 Node 测试环境都有的随机 id。 */
function cryptoId() {
  return globalThis.crypto?.randomUUID?.() ?? `q-${Math.random().toString(36).slice(2)}`;
}
