import type { Audience } from '../../../shared/audience.ts';
import type { Kind } from '../../../shared/domain.ts';
import type { Course } from '../../../shared/domain.ts';

/** A question row as stored inside a frozen `course_versions.content`. */
export type Question = {
  id: string;
  courseId?: string;
  active?: boolean;
  type: 'single' | 'multiple' | 'boolean' | 'fill' | 'text';
  title: string;
  options: { id: string; text: string }[];
  answers: string[];
  explanation?: string;
  points: number;
};

/** Question as exposed to a learner: answers and explanations are stripped. */
export type PublicQuestion = Omit<Question, 'answers' | 'explanation'>;

export type ExamPaper = { questions: Question[]; passScore: number };
export type PublicPaper = { questions: PublicQuestion[]; passScore: number };

/** Frozen course snapshot stored in `course_versions.content`. */
export type CourseContent = Course & { questions?: Question[] };

export type CoursePolicy = { tenantId?: string; audience?: Audience };

/** The `courses` row shape: policy JSON in `data`, publication state in `status`/`version`. */
export type CourseRow = {
  content: CourseContent;
  status: string;
  version: number;
  data: CoursePolicy;
};

export type ExamAttemptRow = {
  id: string;
  tenant_id: string;
  member_id: string;
  course_id: string;
  course_version: number;
  paper: ExamPaper;
  answers: Record<string, string[]>;
  answers_revision: number;
  status: 'active' | 'pending_review' | 'graded';
  score: number | null;
  passed: boolean | null;
  started_at: Date | string;
  expires_at: Date | string;
};

export type TrainingSessionRow = {
  id: string;
  tenant_id: string;
  member_id: string;
  course_id: string;
  course_version: number;
  status: 'active' | 'pending_review' | 'completed' | 'failed';
};

/** The member/course quadruple shared by attempts and training sessions. */
export type CourseRecord = {
  tenant_id: string;
  member_id: string;
  course_id: string;
  course_version: number;
};

export type LearnerTaskCourse = {
  id: string;
  version: number;
  title: string;
  kind: Kind;
};
