import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ClipboardCheck,
  ClipboardList,
  CornerUpLeft,
  NotebookText,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import * as portal from '../../../portal-api';
import type { OrgOverview, OrgProfile } from '../../../portal-api';
import { Empty, PageTitle, displayDate } from '../../../ui';
import { accountHref, go, orgHref } from '../../../routes';
import { roleLabels } from '../../store';
import { useNotify } from '../../shell';
import { OrgStatusBadge } from '../../labels';
import type { OrgRole } from '../../types';

/** 组织概览：规模与完成率来自 `/reports/overview`，待办来自加入申请数。 */
export function OrgDashboard({
  org,
  role,
  pendingJoins,
}: {
  org: OrgProfile;
  role: OrgRole;
  pendingJoins: number;
}) {
  const notify = useNotify();
  const [stats, setStats] = useState<OrgOverview | null>(null);
  const [seeding, setSeeding] = useState(false);
  const reload = useCallback(() => {
    void portal
      .orgOverview(org.id)
      .then(setStats)
      .catch((e: Error) => notify(e.message, true));
  }, [org.id, notify]);
  useEffect(() => {
    reload();
  }, [reload]);

  const importStarter = async () => {
    if (seeding) return;
    setSeeding(true);
    try {
      const res = await portal.importOrgStarterPack(org.id);
      notify(
        res.imported
          ? `已导入 ${res.courses} 门示例课程（学/训/考）与 ${res.knowledge} 份标准知识手册`
          : '示例课程包已存在，可在课程库直接查看',
      );
      reload();
    } catch (e) {
      notify(e instanceof Error ? e.message : '导入示例课程包失败', true);
    } finally {
      setSeeding(false);
    }
  };

  const number = (value: number | undefined) => (value === undefined ? '…' : String(value));
  return (
    <>
      <PageTitle eyebrow={`${roleLabels[role]} · ${org.code}`} title={org.name} description={org.description}>
        <a className="button" href={accountHref('organizations')}>
          <CornerUpLeft size={17} />
          返回个人空间
        </a>
        {stats?.courses === 0 && role !== 'member' && org.status === 'active' && (
          <button type="button" className="button" disabled={seeding} onClick={() => void importStarter()}>
            <Sparkles size={17} />
            {seeding ? '正在导入…' : '一键导入示例课程包'}
          </button>
        )}
        <button type="button" className="button primary" onClick={() => go(orgHref(org.id, 'courses/list'))}>
          <NotebookText size={17} />
          维护课程
        </button>
      </PageTitle>
      <div className="stats-row">
        {[
          {
            label: '课程',
            value: number(stats?.courses),
            note: `${stats?.publishedCourses ?? 0} 门已发布`,
            to: 'courses/list' as const,
          },
          {
            label: '任务',
            value: number(stats?.publishedTasks),
            note: '已发布任务',
            to: 'tasks/list' as const,
          },
          {
            label: '知识文件',
            value: number(stats?.knowledge),
            note: '供课程与 AI 制课引用',
            to: 'knowledge/files' as const,
          },
          {
            label: '任务完成',
            value: stats?.completionRate == null ? '…' : `${stats.completionRate}%`,
            note: `${stats?.completed ?? 0} / ${stats?.assignments ?? 0} 人次`,
            to: 'tasks/progress' as const,
          },
        ].map(({ label, value, note, to }) => (
          <button key={label} type="button" className="stat" onClick={() => go(orgHref(org.id, to))}>
            <div>
              <span>{label}</span>
              <ClipboardList size={20} />
            </div>
            <strong>{value}</strong>
            <p>
              {note} <Check size={14} />
            </p>
          </button>
        ))}
      </div>
      <div className="dashboard-columns">
        <section className="surface">
          <div className="section-heading">
            <div>
              <h2>待处理事项</h2>
              <p>加入申请与待完善内容</p>
            </div>
            <button
              type="button"
              className="text-button"
              onClick={() => go(orgHref(org.id, 'settings/join-requests'))}
            >
              审核申请 <ClipboardCheck size={16} />
            </button>
          </div>
          {pendingJoins ? (
            <button
              type="button"
              className="stat"
              onClick={() => go(orgHref(org.id, 'settings/join-requests'))}
            >
              <div>
                <span>待审核加入申请</span>
                <UserPlus size={20} />
              </div>
              <strong>{pendingJoins}</strong>
              <p>提交后由组织创建者或组织管理员审核</p>
            </button>
          ) : (
            <Empty title="暂无待处理加入申请" hint="成员通过组织编号提交加入申请后会显示在这里。" />
          )}
        </section>
        <section className="surface">
          <div className="section-heading">
            <div>
              <h2>组织信息</h2>
              <p>编号与部门</p>
            </div>
          </div>
          <div className="detail-facts">
            <span>
              组织编号
              <strong>{org.code}</strong>
            </span>
            <span>
              所属行业
              <strong>{org.industry || '—'}</strong>
            </span>
            <span>
              创建时间
              <strong>{displayDate(org.createdAt)}</strong>
            </span>
            <span>
              组织状态
              <strong>
                <OrgStatusBadge status={org.status} />
              </strong>
            </span>
            <span>
              部门
              <strong>{org.departments.join('、') || '—'}</strong>
            </span>
          </div>
        </section>
      </div>
    </>
  );
}
