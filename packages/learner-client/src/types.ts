export type { Course, Task, Kind } from '../../../shared/domain.ts';
import type { Course, Task } from '../../../shared/domain.ts';
export type User = {
  id: string;
  email: string;
  name: string;
  role: string;
  tenantId: string;
  memberId: string;
  department: string;
  platformAdmin: boolean;
};
export type Tenant = { id: string; name: string; shortName: string };
export type Progress = { courseId: string; version: number; lessonId: string; completed_at: string };
export type AttemptSummary = {
  id: string;
  courseId: string;
  version: number;
  title: string;
  status: string;
  score: number | null;
  passed: boolean | null;
  startedAt: string;
  expiresAt: string;
};
export type TrainingSummary = {
  id: string;
  courseId: string;
  version: number;
  title: string;
  status: string;
  score: number | null;
  createdAt: string;
  evaluation?: { feedback: string; passed: boolean } | null;
};
export type Notice = { id: string; title: string; text: string; at: string; href: string; read: boolean };
export type Review = { courseId: string; version: number; rating: number; comment: string };
/** 运营管理里配置的首页布局：未配置时三个数组都为空，组件层整块不渲染。 */
export type HomeLayout = {
  banners: { id: string; title: string; sub: string; image: string; href: string }[];
  sections: { id: string; title: string; kind: 'learn' | 'train' | 'exam'; courseIds: string[] }[];
  recommendations: string[];
};
export type Overview = {
  courses: Course[];
  tasks: Task[];
  completed: string[];
  progress: Progress[];
  attempts: AttemptSummary[];
  training: TrainingSummary[];
  /** 累计口径：`attempts`/`training` 只带最近若干条，统计不能靠数组长度。 */
  stats?: { training: number; passedExams: number };
  favorites: string[];
  reviews: Review[];
  notifications: Notice[];
  /** 运营管理配置的轮播/专区/推荐位；未配置时缺省。 */
  home?: HomeLayout;
};
export type Question = {
  id: string;
  type: 'single' | 'multiple' | 'boolean' | 'fill' | 'text';
  title: string;
  points: number;
  options: { id: string; text: string }[];
};
export type Attempt = {
  answersRevision: number;
  serverNow?: string;
  id: string;
  courseId: string;
  version: number;
  status: string;
  score: number | null;
  passed: boolean | null;
  answers: Record<string, string[]>;
  startedAt: string;
  expiresAt: string;
  paper: { questions: Question[]; passScore: number };
};
export type TrainingMetrics = {
  charsPerMinute: number;
  charCount: number;
  speakingMs: number;
  pauseCount: number;
  pauseMs: number;
  fillerCount: number;
  fillerDensity: number;
  confidence: number | null;
};
export type TrainingMessage = {
  id: string;
  text: string;
  created_at: string;
  speaker: 'learner' | 'ai';
  audioUrl: string | null;
  transcript: string | null;
  metrics: TrainingMetrics | null;
};
export type AutoScore = {
  content: {
    score: number;
    breakdown: { item: string; score: number; comment: string }[];
    keyPoints: { point: string; hit: boolean }[];
  };
  pronunciation: number | null;
  fluency: number;
  total: number;
  weights: { content: number; pronunciation: number; fluency: number };
  summary: string;
  skippedMessages: number;
  scoredAt: string;
  autoPass: boolean | null;
};
export type Training = {
  course?: {id:string;title:string;version:number;role?:string;objective?:string;rubric?:string;trainingMode?:string};
  voice?: { enabled: boolean; retentionDays: number; autoPassScore: number | null };
  session: {
    id: string;
    course_id: string;
    course_version: number;
    status: string;
    score: number | null;
    evaluation: { feedback: string; passed: boolean; scoreAdjustment?: number } | null;
    created_at: string;
    auto_score?: AutoScore | null;
  };
  messages: TrainingMessage[];
};
export type UtteranceResult = {
  messageId: string;
  transcript: string | null;
  transcriptConfidence: number | null;
  metrics: TrainingMetrics | null;
  audioUrl: string;
  durationMs: number | null;
  needsRetry: boolean;
  replayed?: boolean;
  latencyMs?: number;
  notice?: string;
  error?: { code: string; message: string };
};
export type TrainingReply = { reply: { id: string; text: string; audioAssetId: string | null; audioUrl: string | null } };
export type Source = {
  type: 'course' | 'knowledge';
  id: string;
  title: string;
  excerpt: string;
  version?: number;
  cover?: string;
  progress?: number;
};
export type AssistantResult = { mode: string; message: string; sources: Source[]; total?: number };
export type Chat = {
  session: { id: string; app: string; title: string };
  messages: { id: string; text: string; result: AssistantResult; created_at: string }[];
};
