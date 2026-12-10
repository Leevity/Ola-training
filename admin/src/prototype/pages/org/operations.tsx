import { useCallback, useEffect, useState } from 'react';
import { Activity, Download, Image, Megaphone, Plus, Send, Trash2 } from 'lucide-react';
import * as portal from '../../../portal-api';
import { Empty, PageTitle } from '../../../ui';
import { ReviewPanel } from '../../../review-panel';
import { orgHref } from '../../../routes';
import { useNotify } from '../../shell';
import { ContentStatusBadge } from '../../labels';

const go = (href: string) => {
  window.location.hash = href.replace(/^#/, '');
};

export function OrgOperations({
  orgId,
  canReview = false,
  view,
}: {
  orgId: string;
  canReview?: boolean;
  view: 'banners' | 'sections' | 'notices' | 'reports';
}) {
  if (view === 'reports') return <OrgReports orgId={orgId} canReview={canReview} />;
  if (view === 'notices') return <Notices orgId={orgId} />;
  return <LayoutEditor orgId={orgId} view={view} />;
}

const newId = () => Math.random().toString(36).slice(2, 10);

/**
 * 首页轮播 / 专区与推荐位：整份布局文档一次提交，带 `If-Match: revision`。
 * 学员端 `/api/learn/overview` 的 `home` 直接读同一份数据，保存后刷新即生效。
 */
function LayoutEditor({ orgId, view }: { orgId: string; view: 'banners' | 'sections' }) {
  const notify = useNotify();
  const [layout, setLayout] = useState<portal.HomeLayout | null>(null);
  const [courses, setCourses] = useState<portal.OrgCourseRow[]>([]);
  const [saving, setSaving] = useState(false);
  const load = useCallback(
    () =>
      portal
        .orgHomeLayout(orgId)
        .then(setLayout)
        .catch((e: Error) => notify(e.message, true)),
    [orgId, notify],
  );
  useEffect(() => {
    void load();
    void portal
      .orgCourses(orgId)
      .then((page) => setCourses(page.items.filter((course) => course.status === 'published')))
      .catch((e: Error) => notify(e.message, true));
  }, [load, notify]);
  const save = async () => {
    if (!layout) return;
    setSaving(true);
    try {
      const next = await portal.saveOrgHomeLayout(orgId, layout.revision, {
        banners: layout.banners,
        sections: layout.sections,
        recommendations: layout.recommendations,
      });
      setLayout(next);
      notify('首页布局已保存，学员端刷新后生效');
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setSaving(false);
    }
  };
  const patch = (value: Partial<portal.HomeLayout>) =>
    setLayout((current) => (current ? { ...current, ...value } : current));
  if (!layout)
    return (
      <>
        <PageTitle
          eyebrow="组织管理端 / 运营管理"
          title={view === 'banners' ? '首页轮播' : '专区与推荐位'}
          description="正在读取首页布局"
        />
        <Empty title="正在加载运营配置…" />
      </>
    );
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 运营管理"
        title={view === 'banners' ? '首页轮播' : '专区与推荐位'}
        description={
          view === 'banners'
            ? '学员端首页顶部的轮播图，最多 10 条；链接只允许站内 #/ 路径或 https 地址。'
            : '专区决定学员端首页展示哪些课程；推荐位用于把轻量课程排在最前。'
        }
      >
        <button type="button" className="button primary" disabled={saving} onClick={() => void save()}>
          {saving ? '保存中…' : '保存布局'}
        </button>
      </PageTitle>
      <p className="muted info-line">
        当前版本 revision {layout.revision}；其他人先保存时你的提交会返回 409，需要刷新后重新编辑。
      </p>
      {view === 'banners' ? (
        <section className="surface">
          <div className="section-heading">
            <div>
              <h2>轮播（{layout.banners.length} / 10）</h2>
              <p>没有轮播时学员端首页不显示轮播区，不会回退到任何硬编码图片。</p>
            </div>
            <button
              type="button"
              className="button"
              disabled={layout.banners.length >= 10}
              onClick={() =>
                patch({
                  banners: [
                    ...layout.banners,
                    {
                      id: newId(),
                      title: '新的轮播',
                      sub: '',
                      image: '/assets/ola-app-icon.png',
                      href: '#/courses',
                    },
                  ],
                })
              }
            >
              <Plus size={16} /> 添加轮播
            </button>
          </div>
          {layout.banners.length ? (
            layout.banners.map((banner) => (
              <div key={banner.id} className="form-grid" style={{ marginBottom: 18 }}>
                <label className="field">
                  <span>标题</span>
                  <input
                    value={banner.title}
                    maxLength={40}
                    onChange={(e) =>
                      patch({
                        banners: layout.banners.map((item) =>
                          item.id === banner.id ? { ...item, title: e.target.value } : item,
                        ),
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>副标题</span>
                  <input
                    value={banner.sub}
                    maxLength={60}
                    onChange={(e) =>
                      patch({
                        banners: layout.banners.map((item) =>
                          item.id === banner.id ? { ...item, sub: e.target.value } : item,
                        ),
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>图片地址（/assets/ 或 https）</span>
                  <input
                    value={banner.image}
                    onChange={(e) =>
                      patch({
                        banners: layout.banners.map((item) =>
                          item.id === banner.id ? { ...item, image: e.target.value } : item,
                        ),
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>跳转链接（#/ 或 https）</span>
                  <input
                    value={banner.href}
                    onChange={(e) =>
                      patch({
                        banners: layout.banners.map((item) =>
                          item.id === banner.id ? { ...item, href: e.target.value } : item,
                        ),
                      })
                    }
                  />
                </label>
                <button
                  type="button"
                  className="button"
                  onClick={() => patch({ banners: layout.banners.filter((item) => item.id !== banner.id) })}
                >
                  <Trash2 size={15} /> 删除
                </button>
              </div>
            ))
          ) : (
            <Empty title="还没有轮播" hint="添加一条轮播后保存，学员端首页立即显示。" />
          )}
        </section>
      ) : (
        <>
          <section className="surface">
            <div className="section-heading">
              <div>
                <h2>专区（{layout.sections.length} / 5）</h2>
                <p>专区标题显示在学员端首页课程区；课程按选择顺序展示。</p>
              </div>
              <button
                type="button"
                className="button"
                disabled={layout.sections.length >= 5}
                onClick={() =>
                  patch({
                    sections: [
                      ...layout.sections,
                      { id: newId(), title: '企业专区', kind: 'learn', courseIds: [] },
                    ],
                  })
                }
              >
                <Plus size={16} /> 添加专区
              </button>
            </div>
            {layout.sections.length ? (
              layout.sections.map((section) => (
                <div key={section.id} className="form-grid" style={{ marginBottom: 18 }}>
                  <label className="field">
                    <span>专区名称</span>
                    <input
                      value={section.title}
                      maxLength={40}
                      onChange={(e) =>
                        patch({
                          sections: layout.sections.map((item) =>
                            item.id === section.id ? { ...item, title: e.target.value } : item,
                          ),
                        })
                      }
                    />
                  </label>
                  <label className="field">
                    <span>课程类型</span>
                    <select
                      value={section.kind}
                      onChange={(e) =>
                        patch({
                          sections: layout.sections.map((item) =>
                            item.id === section.id
                              ? { ...item, kind: e.target.value as portal.HomeSection['kind'], courseIds: [] }
                              : item,
                          ),
                        })
                      }
                    >
                      <option value="learn">学习</option>
                      <option value="train">训练</option>
                      <option value="exam">考试</option>
                    </select>
                  </label>
                  <div className="field wide">
                    <span>课程</span>
                    <div className="audience-options">
                      {courses.length ? (
                        courses
                          .filter((course) => course.kind === section.kind)
                          .map((course) => (
                            <label key={course.id}>
                              <input
                                type="checkbox"
                                checked={section.courseIds.includes(course.id)}
                                onChange={(e) =>
                                  patch({
                                    sections: layout.sections.map((item) =>
                                      item.id === section.id
                                        ? {
                                            ...item,
                                            courseIds: e.target.checked
                                              ? [...item.courseIds, course.id]
                                              : item.courseIds.filter((id) => id !== course.id),
                                          }
                                        : item,
                                    ),
                                  })
                                }
                              />
                              {course.title}
                            </label>
                          ))
                      ) : (
                        <p className="muted">暂无已发布课程</p>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="button"
                    onClick={() =>
                      patch({ sections: layout.sections.filter((item) => item.id !== section.id) })
                    }
                  >
                    <Trash2 size={15} /> 删除专区
                  </button>
                </div>
              ))
            ) : (
              <Empty title="还没有专区" hint="没有专区时学员端首页课程区显示为空状态。" />
            )}
          </section>
          <section className="surface" style={{ marginTop: 20 }}>
            <div className="section-heading">
              <div>
                <h2>推荐位（{layout.recommendations.length} / 20）</h2>
                <p>勾选的课程会排在推荐列表前面。</p>
              </div>
            </div>
            <div className="audience-options">
              {courses.map((course) => (
                <label key={course.id}>
                  <input
                    type="checkbox"
                    checked={layout.recommendations.includes(course.id)}
                    onChange={(e) =>
                      patch({
                        recommendations: e.target.checked
                          ? [...layout.recommendations, course.id]
                          : layout.recommendations.filter((id) => id !== course.id),
                      })
                    }
                  />
                  {course.title}
                </label>
              ))}
            </div>
          </section>
        </>
      )}
    </>
  );
}

function Notices({ orgId }: { orgId: string }) {
  const notify = useNotify();
  const [items, setItems] = useState<portal.OrgNotice[] | null>(null);
  const [draft, setDraft] = useState({ title: '', body: '' });
  const load = useCallback(
    () =>
      portal
        .orgNotices(orgId)
        .then((page) => setItems(page.items))
        .catch((e: Error) => notify(e.message, true)),
    [orgId, notify],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const act = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run();
      await load();
      notify(label);
    } catch (e) {
      notify((e as Error).message, true);
    }
  };
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 运营管理"
        title="站内公告"
        description="已发布公告会出现在学员端的通知里；草稿只保存在管理端。"
      >
        <button type="button" className="button" onClick={() => go(orgHref(orgId, 'operations/reports'))}>
          <Activity size={17} /> 数据报表
        </button>
      </PageTitle>
      <section className="surface">
        <div className="form-grid">
          <label className="field wide">
            <span>公告标题</span>
            <input
              value={draft.title}
              maxLength={120}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
          </label>
          <label className="field wide">
            <span>正文</span>
            <textarea
              rows={4}
              value={draft.body}
              maxLength={5000}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </label>
        </div>
        <div className="title-actions" style={{ marginTop: 16 }}>
          <button
            type="button"
            className="button"
            disabled={!draft.title.trim()}
            onClick={() =>
              void act('公告已保存为草稿', () =>
                portal.saveOrgNotice(orgId, { ...draft, status: 'draft' }, true),
              ).then(() => setDraft({ title: '', body: '' }))
            }
          >
            存为草稿
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!draft.title.trim()}
            onClick={() =>
              void act('公告已发布', () =>
                portal.saveOrgNotice(orgId, { ...draft, status: 'published' }, true),
              ).then(() => setDraft({ title: '', body: '' }))
            }
          >
            <Send size={16} /> 发布公告
          </button>
        </div>
      </section>
      <section className="surface data-surface" style={{ marginTop: 20 }}>
        {items?.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>公告</th>
                  <th>状态</th>
                  <th>发布时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((notice) => (
                  <tr key={notice.id}>
                    <td>
                      <strong>{notice.title}</strong>
                      <small>{notice.body}</small>
                    </td>
                    <td>
                      <ContentStatusBadge status={notice.status} />
                    </td>
                    <td className="muted">
                      {notice.publishedAt ? new Date(notice.publishedAt).toLocaleString() : '—'}
                    </td>
                    <td className="row-actions">
                      {notice.status === 'draft' && (
                        <button
                          type="button"
                          onClick={() =>
                            void act('公告已发布', () =>
                              portal.saveOrgNotice(orgId, { ...notice, status: 'published' }, false),
                            )
                          }
                        >
                          <Send size={14} /> 发布
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void act('公告已归档', () => portal.deleteOrgNotice(orgId, notice.id))}
                      >
                        <Trash2 size={14} /> 归档
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={items === null ? '正在加载公告…' : '暂无公告'}
            hint="写一条公告并发布，学员端通知中心即可看到。"
          />
        )}
      </section>
    </>
  );
}

/** 数据报表：课程维度按当前版本聚合，任务与学员维度口径与进度监控一致，同时内嵌主观题阅卷与训练复核。 */
function OrgReports({ orgId, canReview }: { orgId: string; canReview: boolean }) {
  const notify = useNotify();
  const [stats, setStats] = useState<portal.OrgOverview | null>(null);
  const [courses, setCourses] = useState<portal.CourseReportRow[]>([]);
  const [members, setMembers] = useState<portal.MemberReportRow[]>([]);
  const [detail, setDetail] = useState<portal.CourseReportDetail | null>(null);
  const loadReports = useCallback(async () => {
    try {
      const [nextStats, nextCourses, nextMembers] = await Promise.all([
        portal.orgOverview(orgId),
        portal.orgCourseReport(orgId),
        portal.orgMemberReport(orgId),
      ]);
      setStats(nextStats);
      setCourses(nextCourses.items);
      setMembers(nextMembers.items);
    } catch (e) {
      notify(e instanceof Error ? e.message : '加载报表失败', true);
    }
  }, [orgId, notify]);
  useEffect(() => {
    void loadReports();
  }, [loadReports]);
  const openDetail = (courseId: string) => {
    setDetail(null);
    void portal
      .orgCourseReportDetail(orgId, courseId)
      .then(setDetail)
      .catch((e: Error) => notify(e.message, true));
  };
  const percent = (value: number | null) => (value == null ? '—' : `${value}%`);
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 运营管理"
        title="数据报表"
        description="课程发布规模、任务完成率与课程/学员维度的学习明细；CSV 由服务端直接生成。"
      />
      <div className="report-summary">
        <div>
          <span>课程</span>
          <strong>
            {stats?.publishedCourses ?? '…'}
            <small>已发布 / {stats?.courses ?? '…'} 门</small>
          </strong>
        </div>
        <div>
          <span>任务完成率</span>
          <strong>{percent(stats?.completionRate ?? null)}</strong>
        </div>
        <div>
          <span>完成人次</span>
          <strong>
            {stats?.completed ?? '…'}
            <small>/ {stats?.assignments ?? '…'} 人次</small>
          </strong>
        </div>
      </div>
      <section className="surface data-surface">
        <div className="toolbar">
          <div>
            <h2>课程报表</h2>
            <p className="muted">分配人数只算当前版本，避免同一门课发布两次后人数翻倍</p>
          </div>
        </div>
        {courses.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>课程</th>
                  <th>版本</th>
                  <th>分配</th>
                  <th>开始</th>
                  <th>完成</th>
                  <th>平均进度</th>
                  <th>平均分</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {courses.map((course) => (
                  <tr key={course.courseId}>
                    <td>
                      <strong>{course.title}</strong>
                      <small>
                        {course.kind === 'learn' ? '学习' : course.kind === 'train' ? '训练' : '考试'}
                      </small>
                    </td>
                    <td className="muted">v{course.version}</td>
                    <td>{course.assigned}</td>
                    <td>{course.started}</td>
                    <td>{course.completed}</td>
                    <td>{percent(course.averageProgress)}</td>
                    <td>{course.averageScore ?? '—'}</td>
                    <td className="row-actions">
                      <button type="button" onClick={() => openDetail(course.courseId)}>
                        明细
                      </button>
                      <a
                        className="button"
                        href={portal.orgCourseReportExportUrl(orgId, course.courseId)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Download size={14} /> CSV
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="暂无课程报表" hint="发布课程并分配任务后，这里会出现课程维度的统计。" />
        )}
      </section>
      {detail && (
        <section className="surface data-surface" style={{ marginTop: 20 }}>
          <div className="toolbar">
            <div>
              <h2>{detail.course.title} · 学员明细</h2>
              <p className="muted">
                已分配 {detail.assigned} 人，完成 {detail.completed} 人（{percent(detail.completionRate)}）
              </p>
            </div>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>成员</th>
                  <th>部门</th>
                  <th>任务期</th>
                  <th>状态</th>
                  <th>课时</th>
                  <th>分数</th>
                </tr>
              </thead>
              <tbody>
                {detail.items.map((item) => (
                  <tr key={item.memberId}>
                    <td>
                      <strong>{item.name}</strong>
                      <small>{item.employeeNo}</small>
                    </td>
                    <td className="muted">{item.department || '未分配部门'}</td>
                    <td>{item.inWindow ? '进行中' : '不在任务期'}</td>
                    <td>{item.completed ? '已完成' : '未完成'}</td>
                    <td>
                      {item.completedLessons} / {item.totalLessons}
                    </td>
                    <td>{item.score ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section className="surface data-surface" style={{ marginTop: 20 }}>
        <div className="toolbar">
          <div>
            <h2>学员报表</h2>
            <p className="muted">完成 = 本人在已发布任务里全部课程项完成</p>
          </div>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>成员</th>
                <th>部门</th>
                <th>任务</th>
                <th>完成率</th>
                <th>已完成课时</th>
                <th>考试均分</th>
              </tr>
            </thead>
            <tbody>
              {members.map((member) => (
                <tr key={member.memberId}>
                  <td>
                    <strong>{member.name}</strong>
                    <small>{member.employeeNo}</small>
                  </td>
                  <td className="muted">{member.department || '未分配部门'}</td>
                  <td>
                    {member.completed} / {member.assigned}
                  </td>
                  <td>{percent(member.completionRate)}</td>
                  <td>{member.lessons}</td>
                  <td>{member.averageExamScore ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {canReview && (
        <div style={{ marginTop: 20 }}>
          <ReviewPanel onDataRefresh={loadReports} />
        </div>
      )}
      <div className="list-summary" style={{ marginTop: 20 }}>
        <span>
          <Activity size={16} /> 报表按课程版本聚合，历史发布的数据不会被覆盖
        </span>
        <span>
          <Megaphone size={16} /> 学员端「我的」统计与此口径一致
        </span>
        <span>
          <Image size={16} /> AI 解读在统一生成阶段接入
        </span>
      </div>
    </>
  );
}
