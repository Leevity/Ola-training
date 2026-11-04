import { randomId } from "../../shared/random-id.ts";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw, Send, Trash2 } from "lucide-react";
import * as api from "@ola/learner-client";
import { protectUnsaved } from "../../shared/navigation-guard";
import { useOfflineGuard } from "@ola/classroom-ui/app-boundary";
import {
  AudioClip,
  VoiceMetricsLine,
  VoiceRecorder,
} from "@ola/classroom-ui/voice";
import { asset, Empty, FixedAction, Page, SectionTitle, Topbar } from "./mobile-ui";
import { usePortal, useRemote, Loading, ErrorState } from "./portal";
import { dateTime } from "../../shared/learner-domain.ts";

const STATUS: Record<string, string> = {
  active: "训练中",
  pending_review: "待评价",
  completed: "已达标",
  failed: "未达标",
};
const TABS: [string, string][] = [
  ["report", "分析报告"],
  ["speech", "话术复盘"],
  ["goal", "训练目标"],
];

export function TrainingPage({
  id,
  go,
  back,
  recap = false,
}: {
  id: string;
  go: (path: string) => void;
  back: () => void;
  recap?: boolean;
}) {
  const { data, notify, refresh } = usePortal();
  const summary = data.training.find((t) => t.id === id);
  const remote = useRemote(() => api.training(id), [
    id,
    summary?.status,
    summary?.score,
  ]);
  const [text, setText] = useState(""),
    [busy, setBusy] = useState(false),
    [voiceBusy, setVoiceBusy] = useState(false),
    [mode, setMode] = useState<"voice" | "text">("voice"),
    [scene, setScene] = useState(false),
    [tab, setTab] = useState("report"),
    [retryId, setRetryId] = useState(""),
    [voiceError, setVoiceError] = useState(""),
    [scoring, setScoring] = useState(false),
    [purging, setPurging] = useState(false);
  // 离线时保存/结束/交评一律禁用：录音上传与文字表达都要落库，假装成功比报错更糟。
  const offlineReason = useOfflineGuard()();
  const draft = useRef(text),
    messageId = useRef(randomId()),
    pending = useRef(false),
    end = useRef<HTMLDivElement>(null),
    attempt = useRef(0);
  draft.current = text;
  useEffect(
    () =>
      protectUnsaved(
        () => Boolean(draft.current.trim()),
        "训练表达尚未保存，离开可能丢失内容。请先保存表达或结束训练，仍要离开？",
      ),
    [],
  );
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [remote.value?.messages.length]);
  if (remote.error)
    return (
      <Page go={go}>
        <Topbar title="训练记录" back={back} />
        <ErrorState message={remote.error} retry={remote.retry} />
      </Page>
    );
  if (!remote.value) return <Loading />;
  const t = remote.value,
    s = t.session,
    c = t.course,
    active = s.status === "active",
    voiceReady = Boolean(t.voice?.enabled) && mode === "voice";
  const working = busy || voiceBusy;
  const blocked = working || Boolean(offlineReason);
  const status = STATUS[s.status] || "训练中";
  const save = async (finish = false) => {
    if (pending.current || (!finish && !text.trim()) || offlineReason) return;
    pending.current = true;
    setBusy(true);
    try {
      if (finish)
        await api.finishTraining(
          id,
          text.trim() ? { id: messageId.current, text: text.trim() } : undefined,
        );
      else await api.sendTraining(id, text.trim(), messageId.current);
      draft.current = "";
      setText("");
      messageId.current = randomId();
      await refresh();
      remote.retry();
      if (finish) go("/recap/" + id);
      else notify("表达已保存");
    } catch (e) {
      notify((e as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  /** 录音上传 → 转写 → 客户回复（含 TTS）。失败保留音频，可单独重试识别。 */
  const record = async (clip: import("@ola/classroom-ui/voice").VoiceClip) => {
    if (offlineReason) throw new Error(offlineReason);
    const ticket = ++attempt.current;
    setVoiceBusy(true);
    setVoiceError("");
    try {
      const result = await api.sendUtterance(id, {
        blob: clip.blob,
        mime: clip.mime,
        durationMs: clip.durationMs,
        clientMessageId: randomId(),
      });
      if (result.needsRetry || result.error) {
        setRetryId(result.messageId);
        setVoiceError(
          result.error?.message ||
            result.notice ||
            "没能听清这段录音，可以重试识别或改用键盘输入。",
        );
        return;
      }
      setRetryId("");
      await api.requestReply(id, result.messageId).catch((e: Error) => {
        // 客户回复失败不影响已经保存的转写，提示后用文字继续。
        notify(`语音已转写，但客户回复未生成：${e.message}`);
      });
      await refresh().catch(() => undefined);
      remote.retry();
    } finally {
      if (ticket === attempt.current) setVoiceBusy(false);
    }
  };
  const retry = async () => {
    if (!retryId || offlineReason) return;
    setVoiceBusy(true);
    setVoiceError("");
    try {
      const value = await api.retryUtterance(id, retryId);
      if (value.needsRetry || value.error) {
        setVoiceError(
          value.error?.message || value.notice || "仍未识别到语音内容，请重录。",
        );
        return;
      }
      setRetryId("");
      await api.requestReply(id, retryId).catch(() => undefined);
      await refresh().catch(() => undefined);
      remote.retry();
    } catch (e) {
      setVoiceError((e as Error).message);
    } finally {
      setVoiceBusy(false);
    }
  };
  const score = async () => {
    if (scoring || offlineReason) return;
    setScoring(true);
    try {
      await api.scoreTraining(id);
      remote.retry();
      notify("已生成 AI 初评，等待管理员确认");
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setScoring(false);
    }
  };
  const purge = async () => {
    if (purging || offlineReason) return;
    if (!window.confirm("删除本次训练的全部录音？转写文字与指标会保留。")) return;
    setPurging(true);
    try {
      const result = await api.purgeRecordings(id);
      remote.retry();
      notify(result.deleted ? `已删除 ${result.deleted} 段录音` : "没有可删除的录音");
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setPurging(false);
    }
  };

  if (active && !recap)
    return (
      <Page go={go} className="chat-page training-expression">
        <Topbar
          title={c?.trainingMode || "训练表达"}
          back={back}
          action={
            <button
              className="text-action"
              disabled={blocked}
              onClick={() => void save(true)}
            >
              {busy ? "保存中" : "结束"}
            </button>
          }
        />
        <div className="chat-person">
          <div className="chat-person-round">表达练习</div>
          <img src={asset("role-a.png")} alt="表达对象" />
          <strong>{c?.role || "训练表达对象"}</strong>
          <small>
            {t.voice?.enabled
              ? "按住说话完成表达，也可以改用键盘输入；结束后由管理员评价"
              : "键盘输入完成表达，结束后由管理员评价"}
          </small>
        </div>
        <div className="chat-scene">
          <span>
            {c?.title || "训练课程"} · v{s.course_version}
          </span>
          <button onClick={() => setScene((v) => !v)}>
            训练场景
            <ChevronDown size={16} />
          </button>
        </div>
        {scene && (
          <div className="scene-panel">
            <strong>训练目标</strong>
            <p>{c?.objective || "请按照课程要求完成表达。"}</p>
            <strong>评价标准</strong>
            <p>{c?.rubric || "由管理员根据训练表达给出评价。"}</p>
          </div>
        )}
        <div className="chat-feed">
          <span className="time-divider">{dateTime(s.created_at)}</span>
          <div className="chat-message ai">
            <img src={asset("role-a.png")} alt="" />
            <div className="bubble-wrap">
              <div className="bubble">
                <small className="training-system-label">训练说明</small>
                围绕训练目标完成表达。每一轮都会进入训练记录，客户会针对你的表达追问一句。
              </div>
            </div>
          </div>
          {t.messages.map((m) => (
            <div
              className={"chat-message " + (m.speaker === "ai" ? "ai" : "me")}
              key={m.id}
            >
              <img
                src={asset(m.speaker === "ai" ? "role-a.png" : "default-avatar.webp")}
                alt=""
              />
              <div className="bubble-wrap">
                <div className="bubble">
                  {m.speaker === "ai" && m.transcript !== null && (
                    <small className="training-system-label">客户</small>
                  )}
                  {m.speaker === "learner" && m.transcript ? m.transcript : m.text}
                </div>
                {m.audioUrl && m.speaker === "ai" && (
                  <AudioClip src={m.audioUrl} label="播放客户语音" />
                )}
                <VoiceMetricsLine metrics={m.metrics} />
                <small className="training-message-time">{dateTime(m.created_at)}</small>
              </div>
            </div>
          ))}
          <div ref={end} />
        </div>
        {(offlineReason || voiceError) && (
          <p className="page-gutter" role="alert">
            <span className="notice">{offlineReason || voiceError}</span>
            {retryId && !offlineReason && (
              <button className="text-action" disabled={voiceBusy} onClick={() => void retry()}>
                重试识别
              </button>
            )}
          </p>
        )}
        {voiceReady ? (
          <div className="chat-composer training-composer">
            <div className="training-mode-switch">
              {(
                [
                  ["voice", "按住说话"],
                  ["text", "键盘输入"],
                ] as [string, string][]
              ).map(([value, label]) => (
                <button
                  key={value}
                  className={mode === value ? "selected" : ""}
                  aria-pressed={mode === value}
                  disabled={working}
                  onClick={() => setMode(value as "voice" | "text")}
                >
                  {label}
                </button>
              ))}
            </div>
            <VoiceRecorder
              busy={working}
              disabled={Boolean(offlineReason)}
              retentionDays={t.voice?.retentionDays ?? 90}
              noticeId={"training:" + id}
              onRecorded={record}
            />
          </div>
        ) : (
          <>
            {t.voice?.enabled && (
              <div className="training-mode-switch">
                {(
                  [
                    ["voice", "按住说话"],
                    ["text", "键盘输入"],
                  ] as [string, string][]
                ).map(([value, label]) => (
                  <button
                    key={value}
                    className={mode === value ? "selected" : ""}
                    aria-pressed={mode === value}
                    disabled={working}
                    onClick={() => setMode(value as "voice" | "text")}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <form
              className="chat-composer training-composer"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <textarea
                disabled={busy}
                rows={2}
                aria-label="本轮表达"
                maxLength={10000}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  messageId.current = randomId();
                }}
                placeholder="输入你的表达…"
              />
              <button
                className="primary-button"
                disabled={blocked || !text.trim()}
                aria-label="保存表达"
              >
                <Send size={18} />
              </button>
            </form>
          </>
        )}
      </Page>
    );

  // 复盘：AI 初评与录音回听、删除都在这里，评价结论仍由管理员确认。
  const auto = s.auto_score;
  return (
    <Page go={go} className="detail-page with-action recap-page">
      <Topbar title="训练复盘" back={back} />
      <div className="recap-hero">
        <div>
          <h1>{c?.title || "训练记录"}</h1>
          <p>
            {dateTime(s.created_at)} · v{s.course_version}
          </p>
        </div>
        <div>
          {s.score !== null && (
            <>
              <b>{s.score}</b>
              <small>/100</small>
            </>
          )}
          <span>{status}</span>
        </div>
      </div>
      <div className="detail-tabs">
        {TABS.map(([value, title]) => (
          <button
            className={tab === value ? "selected" : ""}
            key={value}
            aria-pressed={tab === value}
            onClick={() => setTab(value)}
          >
            {title}
          </button>
        ))}
      </div>
      <main className="page-gutter recap-main">
        {tab === "report" ? (
          <>
            <SectionTitle title="训练总评" />
            {s.evaluation ? (
              <div className={`feedback-card ${s.evaluation.passed ? "positive" : ""}`}>
                <strong>{s.evaluation.passed ? "本次训练已达标" : "继续练习，完善表达"}</strong>
                <p>{s.evaluation.feedback}</p>
              </div>
            ) : (
              <Empty
                title={active ? "训练尚未结束" : "等待管理员评价"}
                hint={
                  active
                    ? "返回训练保存表达并结束后提交评价。"
                    : "表达已保存，评价完成后会展示真实分数与反馈。"
                }
              />
            )}
            {auto ? (
              <div className="recap-auto">
                <strong>AI 初评 {auto.total} 分</strong>
                <p>
                  内容 {auto.content.score} · 发音{" "}
                  {auto.pronunciation === null ? "未评测" : auto.pronunciation} · 流利度{" "}
                  {auto.fluency}
                  {auto.skippedMessages > 0
                    ? ` · ${auto.skippedMessages} 条未识别未计入`
                    : ""}
                </p>
                {auto.summary && <p>{auto.summary}</p>}
                <small>
                  {auto.autoPass === true
                    ? "已达自动通过线，等待管理员确认。"
                    : auto.autoPass === false
                      ? "未达自动通过线，可再练一次。"
                      : "初评仅供参考，最终结果由管理员确认。"}
                </small>
              </div>
            ) : (
              !active && (
                <button
                  className="primary-button"
                  disabled={scoring || Boolean(offlineReason)}
                  onClick={() => void score()}
                >
                  {scoring ? "正在生成…" : "生成 AI 初评"}
                </button>
              )
            )}
          </>
        ) : tab === "speech" ? (
          <>
            <SectionTitle title="表达回顾" />
            {t.messages.length ? (
              t.messages.map((m, i) => (
                <div
                  className={"feedback-card " + (m.speaker === "ai" ? "" : "positive")}
                  key={m.id}
                >
                  <strong>
                    {m.speaker === "ai" ? "客户回复" : `我的表达 · 第 ${i + 1} 次`}
                  </strong>
                  <p>{m.transcript || m.text}</p>
                  {m.audioUrl && (
                    <AudioClip
                      src={m.audioUrl}
                      label={m.speaker === "ai" ? "播放客户语音" : "播放我的录音"}
                    />
                  )}
                  <VoiceMetricsLine metrics={m.metrics} />
                  <small>{dateTime(m.created_at)}</small>
                </div>
              ))
            ) : (
              <Empty title="暂无表达记录" hint="保存表达后可在这里复盘" />
            )}
            {t.messages.some((m) => m.speaker !== "ai" && m.audioUrl) && (
              <button
                className="text-action"
                disabled={purging || Boolean(offlineReason)}
                onClick={() => void purge()}
              >
                <Trash2 size={14} />
                {purging ? "正在删除…" : "删除我的录音（保留转写）"}
              </button>
            )}
          </>
        ) : (
          <>
            <SectionTitle title="训练目标" />
            <div className="feedback-card">
              <p>{c?.objective || "请参阅课程训练目标。"}</p>
            </div>
            <SectionTitle title="评价标准" />
            <div className="feedback-card">
              <p>{c?.rubric || "由管理员根据训练表达给出评价。"}</p>
            </div>
          </>
        )}
      </main>
      <FixedAction
        disabled={busy || Boolean(offlineReason)}
        onClick={async () => {
          if (active) {
            go("/training/" + id);
            return;
          }
          if (s.status === "pending_review") {
            go("/my/history");
            return;
          }
          if (pending.current || offlineReason) return;
          pending.current = true;
          setBusy(true);
          try {
            const result = await api.startTraining({
              id: s.course_id,
              version: s.course_version,
            });
            go("/training/" + result.id);
          } catch (e) {
            notify((e as Error).message);
          } finally {
            pending.current = false;
            setBusy(false);
          }
        }}
      >
        {active ? "继续训练" : s.status === "pending_review" ? "查看训练记录" : "重新训练"}
        {active || s.status === "pending_review" ? (
          <ChevronRight size={18} />
        ) : (
          <RotateCcw size={17} />
        )}
      </FixedAction>
    </Page>
  );
}
