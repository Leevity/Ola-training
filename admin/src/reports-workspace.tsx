import { useEffect, useRef, useState } from "react";
import { CheckCircle2, ClipboardCheck, ListChecks, Users } from "lucide-react";
import type { Audit, Task } from "./domain";
import * as api from "./api";
import { TaskReportPanel } from "./task-report-panel";
import { ReviewPanel } from "./review-panel";
import { Empty } from "./ui";
import { displayDate } from "./ui";

const AUDIT_PAGE = 20;

/** 操作记录走服务端分页：bootstrap 只带最近 100 条，历史记录按需翻页读取。 */
function AuditPanel() {
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<api.Page<Audit> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [epoch, setEpoch] = useState(0);
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api
      .auditList({ limit: AUDIT_PAGE, offset })
      .then((value) => {
        if (active) setData(value);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [offset, epoch]);
  const total = data?.total ?? 0;
  const items = data?.items ?? [];
  return (
    <section className="surface" ref={panelRef} tabIndex={-1}>
      <div className="section-heading">
        <div>
          <h2>管理操作记录</h2>
          <p>当前企业的内容维护、分配与配置操作</p>
        </div>
        {data && (
          <span className="muted">
            共 {total} 条
            {total > 0 &&
              ` · 第 ${offset + 1}–${offset + items.length} 条`}
          </span>
        )}
      </div>
      {error ? (
        <>
          <p role="alert" className="error-message">
            操作记录读取失败：{error}
          </p>
          <div className="title-actions">
            <button
              className="button"
              disabled={loading}
              onClick={() => setEpoch((value) => value + 1)}
            >
              重试读取记录
            </button>
            {offset > 0 && (
              <button className="button" onClick={() => setOffset(0)}>
                返回第一页
              </button>
            )}
          </div>
        </>
      ) : loading ? (
        <p role="status" className="notice">
          正在读取操作记录…
        </p>
      ) : items.length ? (
        <>
          <div className="audit-list">
            {items.map((a) => (
              <div key={a.id}>
                <span className="audit-icon">
                  <CheckCircle2 size={17} />
                </span>
                <div>
                  <strong>{a.action}</strong>
                  <p>{a.target}</p>
                </div>
                <time>{displayDate(a.at)}</time>
              </div>
            ))}
          </div>
          {total > AUDIT_PAGE && (
            <div className="title-actions">
              <span className="muted">
                第 {Math.floor(offset / AUDIT_PAGE) + 1} /{" "}
                {Math.ceil(total / AUDIT_PAGE)} 页
              </span>
              <button
                className="button"
                disabled={offset <= 0}
                onClick={() => {
                  setOffset((value) => Math.max(0, value - AUDIT_PAGE));
                  panelRef.current?.focus();
                }}
              >
                上一页
              </button>
              <button
                className="button"
                disabled={offset + AUDIT_PAGE >= total}
                onClick={() => {
                  setOffset((value) => value + AUDIT_PAGE);
                  panelRef.current?.focus();
                }}
              >
                下一页
              </button>
            </div>
          )}
        </>
      ) : (
        <Empty
          title="暂无操作记录"
          hint="维护课程、任务和企业资料后会记录在这里。"
        />
      )}
    </section>
  );
}

export function ReportsWorkspace({
  tasks,
  canReview,
  canAudit = canReview,
  onRefresh,
}: {
  tasks: Task[];
  canReview: boolean;
  canAudit?: boolean;
  onRefresh: () => Promise<void>;
}) {
  const [tab, setTab] = useState("tasks");
  const assigned = tasks.filter((t) => t.status === "published");
  const tabs = [
    ["tasks", "任务完成明细"],
    ...(canReview ? [["reviews", "待评记录"]] : []),
    ...(canAudit ? [["audit", "管理操作记录"]] : []),
  ];
  return (
    <div className="reports-workspace">
      <div className="report-metrics">
        {[
          {
            label: "已发布任务",
            value: assigned.length,
            unit: "项",
            Icon: ListChecks,
          },
          {
            label: "接收成员（去重）",
            value: new Set(assigned.flatMap((t) => t.memberIds)).size,
            unit: "人",
            Icon: Users,
          },
          {
            label: "已完成任务分配",
            value: assigned.reduce(
              (n, t) => n + t.completedMemberIds.length,
              0,
            ),
            unit: "人次",
            Icon: ClipboardCheck,
          },
        ].map(({ label, value, unit, Icon }) => (
          <section key={label}>
            <span className="metric-icon">
              <Icon size={21} />
            </span>
            <div>
              <p>{label}</p>
              <strong>
                {value}
                <small>{unit}</small>
              </strong>
            </div>
          </section>
        ))}
      </div>
      <nav className="workspace-tabs" aria-label="报告分类">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            aria-current={tab === id ? "page" : undefined}
            className={tab === id ? "selected" : ""}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab === "tasks" && (
        <TaskReportPanel tasks={tasks} onDataRefresh={onRefresh} />
      )}
      {tab === "reviews" && canReview && (
        <ReviewPanel onDataRefresh={onRefresh} />
      )}
      {tab === "audit" && canAudit && <AuditPanel />}
    </div>
  );
}
