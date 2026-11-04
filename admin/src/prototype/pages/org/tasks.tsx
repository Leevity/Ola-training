import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, Copy, Download, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import * as api from '../../../api';
import * as portal from '../../../portal-api';
import { Empty, PageTitle } from '../../../ui';
import { orgHref } from '../../../routes';
import { useNotify } from '../../shell';
import { ContentStatusBadge } from '../../labels';

const go = (href: string) => {
  window.location.hash = href.replace(/^#/, '');
};

export function OrgTasks({
  orgId,
  readOnly,
  view,
}: {
  orgId: string;
  readOnly: boolean;
  view: 'list' | 'new' | 'progress';
}) {
  const notify = useNotify();
  const [tasks, setTasks] = useState<api.TaskSummary[] | null>(null);
  const load = useCallback(
    () =>
      portal
        .orgTasks(orgId)
        .then((page) => setTasks(page.items))
        .catch((e: Error) => notify(e.message, true)),
    [orgId, notify],
  );
  useEffect(() => {
    void load();
  }, [load]);

  if (view === 'new')
    return (
      <NewTask
        orgId={orgId}
        onCreated={() => void load()}
        openEditor={(id) => go(orgHref(orgId, 'tasks/list') + `?edit=${id}`)}
      />
    );
  if (view === 'progress') return <TaskProgress orgId={orgId} tasks={tasks} reload={load} />;
  return <TaskList orgId={orgId} tasks={tasks} reload={load} readOnly={readOnly} />;
}

function TaskList({
  orgId,
  tasks,
  reload,
  readOnly,
}: {
  orgId: string;
  tasks: api.TaskSummary[] | null;
  reload: () => Promise<void>;
  readOnly: boolean;
}) {
  const notify = useNotify();
  const [busy, setBusy] = useState('');
  const params = new URLSearchParams(window.location.hash.split('?')[1]);
  const editingId = params.get('edit');
  const [editing, setEditing] = useState<api.TaskSummary | null>(
    () => tasks?.find((t) => t.id === editingId) ?? null,
  );
  // 列表异步到达后补挂编辑器：直接刷新带 ?edit= 的链接时 tasks 还是 null。
  useEffect(() => {
    if (editingId && !editing && tasks) setEditing(tasks.find((t) => t.id === editingId) ?? null);
  }, [editing, editingId, tasks]);
  const act = async (label: string, id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await run();
      await reload();
      notify(label);
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 任务管理"
        title="任务列表"
        description="任务把课程分配给指定成员或分组，发布后学员端「任务」可见；已发布任务不可原地修改，复制成草稿后再编辑。"
      >
        <button type="button" className="button primary" onClick={() => go(orgHref(orgId, 'tasks/new'))}>
          <Plus size={17} />
          新建任务
        </button>
      </PageTitle>
      {editing && !readOnly && (
        <TaskEditor
          orgId={orgId}
          task={editing}
          onClose={() => {
            setEditing(null);
            history.replaceState(
              history.state,
              '',
              `${location.pathname}${location.search}${orgHref(orgId, 'tasks/list')}`,
            );
          }}
          onSaved={async () => {
            setEditing(null);
            await reload();
          }}
        />
      )}
      <section className="surface data-surface">
        {tasks?.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>任务</th>
                  <th>周期</th>
                  <th>状态</th>
                  <th>课程</th>
                  <th>学员</th>
                  <th>完成</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((task) => (
                  <tr key={task.id}>
                    <td>
                      <strong>{task.title}</strong>
                      <small>{task.description}</small>
                    </td>
                    <td className="muted">
                      {task.start} → {task.due}
                    </td>
                    <td>
                      <ContentStatusBadge status={task.status} />
                    </td>
                    <td>{task.courseIds.length} 门</td>
                    <td>{task.memberIds.length} 人</td>
                    <td>
                      {task.completedMemberIds.length} / {task.memberIds.length}
                    </td>
                    <td className="row-actions">
                      {!readOnly && task.status === 'draft' && (
                        <button type="button" onClick={() => setEditing(task)}>
                          <Pencil size={14} /> 编辑
                        </button>
                      )}
                      {!readOnly && (
                        <button
                          type="button"
                          disabled={busy === task.id}
                          onClick={() =>
                            void act('已复制为草稿', task.id, () => portal.duplicateOrgTask(orgId, task.id))
                          }
                        >
                          <Copy size={14} /> 复制
                        </button>
                      )}
                      {!readOnly && task.status === 'published' && (
                        <button
                          type="button"
                          disabled={busy === task.id}
                          onClick={() =>
                            void act('任务已归档', task.id, () =>
                              portal.setOrgTaskArchived(orgId, task.id, true),
                            )
                          }
                        >
                          <Trash2 size={14} /> 归档
                        </button>
                      )}
                      {!readOnly && task.status === 'archived' && (
                        <button
                          type="button"
                          disabled={busy === task.id}
                          onClick={() =>
                            void act('已恢复为草稿', task.id, () =>
                              portal.setOrgTaskArchived(orgId, task.id, false),
                            )
                          }
                        >
                          <RotateCcw size={14} /> 恢复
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
            title={tasks === null ? '正在加载任务…' : '暂无任务'}
            hint="新建任务后按分组选择接收人，发布即分配到学员端。"
          />
        )}
      </section>
      {readOnly && <p className="muted info-line">你当前的角色只能查看任务。</p>}
    </>
  );
}

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

type Draft = {
  title: string;
  description: string;
  start: string;
  due: string;
  sequential: boolean;
  courseIds: string[];
  groupIds: string[];
  memberIds: string[];
};

const emptyDraft = (): Draft => ({
  title: '',
  description: '',
  start: today(),
  due: plusDays(7),
  sequential: false,
  courseIds: [],
  groupIds: [],
  memberIds: [],
});

/** 新建任务：接收人按分组选，服务端保存时展开成逐人名单并逐人校验课程可见范围。 */
function NewTask({
  orgId,
  onCreated,
  openEditor: _openEditor,
}: {
  orgId: string;
  onCreated: () => void;
  openEditor: (id: string) => void;
}) {
  return <TaskEditor orgId={orgId} onClose={() => go(orgHref(orgId, 'tasks/list'))} onSaved={onCreated} />;
}

function TaskEditor({
  orgId,
  task,
  onClose,
  onSaved,
}: {
  orgId: string;
  task?: api.TaskSummary;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const notify = useNotify();
  const [draft, setDraft] = useState<Draft>(() =>
    task
      ? {
          title: task.title,
          description: task.description,
          start: task.start,
          due: task.due,
          sequential: false,
          courseIds: task.courseIds,
          groupIds: [],
          memberIds: task.memberIds,
        }
      : emptyDraft(),
  );
  const [groups, setGroups] = useState<portal.OrgMemberGroup[]>([]);
  const [templates, setTemplates] = useState<portal.OrgTaskTemplate[]>([]);
  const [courses, setCourses] = useState<portal.OrgCourseRow[]>([]);
  const [saving, setSaving] = useState('');
  useEffect(() => {
    void Promise.all([
      portal.orgMemberGroups(orgId),
      portal.orgCourses(orgId),
      portal.orgTaskTemplates(orgId),
    ])
      .then(([g, c, t]) => {
        setGroups(g.items);
        setCourses(c.items.filter((course) => course.status === 'published'));
        setTemplates(t.items);
      })
      .catch((e: Error) => notify(e.message, true));
  }, [orgId, notify]);
  const patch = (value: Partial<Draft>) => setDraft((current) => ({ ...current, ...value }));
  const toggle = (key: 'courseIds' | 'groupIds', id: string, checked: boolean) =>
    patch({
      [key]: checked ? [...draft[key], id] : draft[key].filter((value) => value !== id),
    } as Partial<Draft>);
  const recipients = useMemo(() => {
    const fromGroups = groups
      .filter((group) => draft.groupIds.includes(group.id))
      .flatMap((group) => group.memberIds);
    return [...new Set([...draft.memberIds, ...fromGroups])];
  }, [draft.groupIds, draft.memberIds, groups]);
  const save = async (publish: boolean) => {
    setSaving(publish ? 'publish' : 'draft');
    try {
      await portal.saveOrgTask(
        orgId,
        {
          id: task?.id,
          title: draft.title,
          description: draft.description,
          start: draft.start,
          due: draft.due,
          sequential: draft.sequential,
          courseIds: draft.courseIds,
          memberIds: task ? draft.memberIds : [],
          groupIds: draft.groupIds,
          publish,
        },
        !task,
      );
      notify(publish ? '任务已发布并分配' : '任务已保存为草稿');
      await onSaved();
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setSaving('');
    }
  };
  const applyTemplate = (template: portal.OrgTaskTemplate) => {
    patch({
      title: template.title,
      description: template.description,
      start: today(),
      due: plusDays(template.windowDays),
      sequential: template.sequential,
      courseIds: template.courseIds,
      groupIds: template.groupIds,
    });
  };
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 任务管理"
        title={task ? `编辑任务：${task.title}` : '新建任务'}
        description="接收人按分组选择，发布时逐人校验课程可见范围；发布后任务冻结课程版本。"
      >
        <button type="button" className="button" onClick={onClose}>
          返回列表
        </button>
      </PageTitle>
      <div className="dashboard-columns">
        <section className="surface">
          <div className="section-heading">
            <div>
              <h2>任务信息</h2>
              <p>起止日期决定学员端何时能看到任务与课时是否解锁</p>
            </div>
          </div>
          <label className="field">
            <span>任务名称</span>
            <input value={draft.title} onChange={(e) => patch({ title: e.target.value })} maxLength={80} />
          </label>
          <label className="field">
            <span>说明</span>
            <textarea
              value={draft.description}
              onChange={(e) => patch({ description: e.target.value })}
              rows={3}
              maxLength={2000}
            />
          </label>
          <div className="field-row">
            <label className="field">
              <span>开始日期</span>
              <input type="date" value={draft.start} onChange={(e) => patch({ start: e.target.value })} />
            </label>
            <label className="field">
              <span>截止日期</span>
              <input type="date" value={draft.due} onChange={(e) => patch({ due: e.target.value })} />
            </label>
          </div>
          <label className="field">
            <span>课程顺序</span>
            <select
              value={draft.sequential ? 'strict' : 'free'}
              onChange={(e) => patch({ sequential: e.target.value === 'strict' })}
            >
              <option value="free">自由学习（课程可任意顺序）</option>
              <option value="strict">按顺序解锁（完成前一门才解锁下一门）</option>
            </select>
          </label>
          {!task && templates.length > 0 && (
            <div className="audience-options">
              {templates.map((template) => (
                <button key={template.id} type="button" onClick={() => applyTemplate(template)}>
                  {template.name}
                  <span className="muted">{template.windowDays} 天</span>
                </button>
              ))}
            </div>
          )}
        </section>
        <section className="surface">
          <div className="section-heading">
            <div>
              <h2>接收范围</h2>
              <p>{recipients.length} 名接收成员（分组只用于选择，保存后仍是逐人名单）</p>
            </div>
          </div>
          {groups.length ? (
            <div className="audience-options">
              {groups.map((group) => (
                <label key={group.id}>
                  <input
                    type="checkbox"
                    checked={draft.groupIds.includes(group.id)}
                    onChange={(e) => toggle('groupIds', group.id, e.target.checked)}
                  />
                  {group.name}
                  <span className="muted">{group.members} 人</span>
                </label>
              ))}
            </div>
          ) : (
            <Empty
              title="暂无成员分组"
              hint="在系统设置 / 成员与角色里添加成员后，可在任务页按分组选择接收人。"
            />
          )}
          <div className="section-heading">
            <div>
              <h2>课程</h2>
              <p>只有已发布的课程能编排进任务</p>
            </div>
          </div>
          {courses.length ? (
            <div className="audience-options">
              {courses.map((course) => (
                <label key={course.id}>
                  <input
                    type="checkbox"
                    checked={draft.courseIds.includes(course.id)}
                    onChange={(e) => toggle('courseIds', course.id, e.target.checked)}
                  />
                  {course.title}
                  <span className="muted">
                    {course.kind === 'learn' ? '学习' : course.kind === 'train' ? '训练' : '考试'}
                  </span>
                </label>
              ))}
            </div>
          ) : (
            <Empty title="暂无已发布课程" hint="发布课程后才能编排任务。" />
          )}
          <div className="form-actions">
            <button
              type="button"
              className="button"
              disabled={Boolean(saving) || !draft.title.trim()}
              onClick={() => void save(false)}
            >
              {saving === 'draft' ? '保存中…' : '保存草稿'}
            </button>
            <button
              type="button"
              className="button primary"
              disabled={Boolean(saving) || !draft.title.trim() || !recipients.length}
              onClick={() => void save(true)}
            >
              {saving === 'publish' ? '发布中…' : '发布并分配'}
            </button>
          </div>
        </section>
      </div>
    </>
  );
}

function TaskProgress({
  orgId,
  tasks,
  reload: _reload,
}: {
  orgId: string;
  tasks: api.TaskSummary[] | null;
  reload: () => Promise<void>;
}) {
  const notify = useNotify();
  const published = tasks?.filter((task) => task.status === 'published') ?? [];
  const [selected, setSelected] = useState('');
  const [report, setReport] = useState<portal.OrgTaskReport | null>(null);
  useEffect(() => {
    if (!selected && published.length) setSelected(published[0].id);
  }, [published, selected]);
  useEffect(() => {
    if (!selected) return;
    setReport(null);
    void portal
      .orgTaskReport(orgId, selected)
      .then(setReport)
      .catch((e: Error) => notify(e.message, true));
  }, [orgId, selected, notify]);
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 任务管理"
        title="进度监控"
        description="按已发布任务查看每个成员的课程完成情况；课程与学员维度的报表在运营管理的「数据报表」里。"
      >
        <button type="button" className="button" onClick={() => go(orgHref(orgId, 'operations/reports'))}>
          <Activity size={17} /> 数据报表
        </button>
      </PageTitle>
      {published.length > 1 && (
        <label className="field">
          <span>选择任务</span>
          <select value={selected} onChange={(e) => setSelected(e.target.value)}>
            {published.map((task) => (
              <option key={task.id} value={task.id}>
                {task.title}（{task.start} → {task.due}）
              </option>
            ))}
          </select>
        </label>
      )}
      {selected && (
        <div className="list-summary">
          <span>
            <strong>{report?.completed ?? 0}</strong> 人已完成
          </span>
          <span>
            <strong>{report?.total ?? 0}</strong> 名学员
          </span>
          <a
            className="button"
            href={portal.orgTaskExportUrl(orgId, selected)}
            target="_blank"
            rel="noreferrer"
          >
            <Download size={16} /> 导出 CSV
          </a>
        </div>
      )}
      <section className="surface data-surface">
        {report?.items.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>成员</th>
                  <th>部门</th>
                  <th>课程完成</th>
                  <th>任务状态</th>
                  <th>最后学习</th>
                </tr>
              </thead>
              <tbody>
                {report.items.map((item) => (
                  <tr key={item.memberId}>
                    <td>
                      <strong>{item.name}</strong>
                      <small>{item.employeeNo}</small>
                    </td>
                    <td className="muted">{item.department || '未分配部门'}</td>
                    <td>
                      {item.completedCourses} / {item.totalCourses}
                    </td>
                    <td>{item.completed ? '已完成' : '进行中'}</td>
                    <td className="muted">
                      {item.lastActivity ? new Date(item.lastActivity).toLocaleString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={published.length ? (report === null ? '正在加载报表…' : '暂无学员数据') : '暂无已发布任务'}
            hint={published.length ? '发布任务并分配学员后，这里会显示完成进度。' : '先发布一个任务。'}
          />
        )}
      </section>
    </>
  );
}
