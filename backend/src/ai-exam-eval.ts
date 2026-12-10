import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Database, Queryable } from './db.ts';
import type { Config } from './config.ts';
import { requireAdmin, requireContent, requireTenant, type Actor } from './auth.ts';
import { orgFromRequest } from './orgs.ts';
import { actorForOrg } from './tasks-shared.ts';
import { bad, HttpError, missing } from './errors.ts';
import { id, pathId, questionInput } from './schemas.ts';
import { getCourse, mutate } from './store.ts';
import { callModel, loadProvider } from './ai-provider.ts';
import { recordUsage } from './usage.ts';
import { listOf, recordOf } from './json-value.ts';
import { distributePointsTo100 } from '../../shared/question-import.ts';

const batchBody = z.object({
  questions: z.array(questionInput).min(1).max(50),
});

const generateBody = z
  .object({
    knowledgeIds: z.array(id).max(10).default([]),
    singleCount: z.number().int().min(0).max(20).default(3),
    multipleCount: z.number().int().min(0).max(20).default(1),
    booleanCount: z.number().int().min(0).max(20).default(1),
    textCount: z.number().int().min(0).max(10).default(0),
    requirement: z.string().trim().max(4000).default(''),
  })
  .refine(
    (v) =>
      v.singleCount + v.multipleCount + v.booleanCount + v.textCount >= 1 &&
      v.singleCount + v.multipleCount + v.booleanCount + v.textCount <= 25,
    '单次生成题量须在 1 至 25 题之间',
  );

const assistBody = z.object({
  resource: z.enum(['training', 'exam-attempts']),
  recordId: id,
});

function parseModelJson(raw: string): unknown {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.search(/[{[]/);
    const endObj = cleaned.lastIndexOf('}');
    const endArr = cleaned.lastIndexOf(']');
    const end = Math.max(endObj, endArr);
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function saveQuestionBatch(
  db: Database,
  actor: Actor,
  courseId: string,
  items: z.infer<typeof questionInput>[],
  ifMatch?: string,
) {
  return mutate(db, actor, ifMatch, '批量导入考试试题', courseId, async (tx) => {
    const course = await getCourse(tx, actor.tenantId, courseId);
    if (course.kind !== 'exam') throw bad('只有考试课程可导入试题');
    if (course.status === 'archived') throw bad('课程已归档，请恢复后再导入试题');
    const saved = [];
    for (const raw of items) {
      if (raw.courseId !== courseId) throw bad('试题归属课程不一致');
      const qId = raw.id || randomUUID();
      const value = { ...raw, id: qId, courseId, active: raw.active !== false };
      await tx.query(
        `INSERT INTO questions(id,tenant_id,course_id,data) VALUES($1,$2,$3,$4)
         ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data WHERE questions.tenant_id=EXCLUDED.tenant_id AND questions.course_id=EXCLUDED.course_id`,
        [qId, actor.tenantId, courseId, JSON.stringify(value)],
      );
      saved.push(value);
    }
    return { saved: saved.length, items: saved };
  });
}

async function generateExamQuestions(
  db: Database,
  config: Config,
  tenantId: string,
  courseId: string,
  input: z.infer<typeof generateBody>,
) {
  const course = await getCourse(db, tenantId, courseId);
  if (course.kind !== 'exam') throw bad('请选择考试课程生成试题');
  let materialText = '';
  for (const kId of [...new Set(input.knowledgeIds)]) {
    const row = (
      await db.query('SELECT name,text_content,status FROM knowledge WHERE tenant_id=$1 AND id=$2', [
        tenantId,
        kId,
      ])
    ).rows[0];
    if (!row || row.status !== 'ready' || !String(row.text_content || '').trim()) {
      throw bad('所选知识文件不存在或尚未解析正文');
    }
    materialText += `\n\n## 资料：${String(row.name)}\n${String(row.text_content)}`;
  }
  if (materialText.length > 80000) throw bad('所选知识文件正文超过 8 万字，请精简资料范围');

  const provider = await loadProvider(db, config, tenantId, 'question_gen');
  const system = [
    '你是严谨的企业培训命题专家。请严格依据给定课程主题与知识资料生成考试试题。',
    '不得编造资料之外的业务数字或政策；只输出合法 JSON 对象，不要任何 Markdown 代码块。',
    '输出格式：{"questions":[{"type":"single|multiple|boolean|text","title":"题干","options":[{"id":"A","text":"选项内容"}],"answers":["A"],"explanation":"解析"}]}',
    '规则：single/multiple 提供 3-4 个选项（id 为 A/B/C/D），boolean 选项固定为 [{"id":"A","text":"正确"},{"id":"B","text":"错误"}] 且 answers 为 ["A"] 或 ["B"]，text 的 options 为 [] 且 answers 为 ["参考答案要点"]。',
  ].join('\n');
  const userPrompt = JSON.stringify({
    courseTitle: course.title,
    courseSummary: course.summary,
    requirement: input.requirement,
    counts: {
      single: input.singleCount,
      multiple: input.multipleCount,
      boolean: input.booleanCount,
      text: input.textCount,
    },
    materials: materialText.slice(0, 60000),
  });

  const rawReply = await callModel(config, provider, system, userPrompt, { maxOutputTokens: 4096 });
  await recordUsage(db, {
    tenantId,
    category: 'llm',
    provider: 'openai-compatible',
    model: provider.model,
    characters: rawReply.length + userPrompt.length,
  });

  const parsedRoot = parseModelJson(rawReply);
  const rawList = Array.isArray(parsedRoot) ? parsedRoot : listOf(recordOf(parsedRoot).questions);
  if (!rawList.length) {
    throw new HttpError(502, 'AI_INVALID_RESPONSE', '模型未返回可识别的试题列表，请重试');
  }

  const normalized: Omit<z.infer<typeof questionInput>, 'points'>[] = [];
  for (const entry of rawList.slice(0, 25)) {
    const obj = recordOf(entry);
    const rawType = String(obj.type || 'single');
    const type: 'single' | 'multiple' | 'boolean' | 'text' =
      rawType === 'multiple' || rawType === 'boolean' || rawType === 'text' ? rawType : 'single';
    const title = String(obj.title || '')
      .trim()
      .slice(0, 2000);
    if (!title) continue;
    const options =
      type === 'boolean'
        ? [
            { id: 'A', text: '正确' },
            { id: 'B', text: '错误' },
          ]
        : type === 'text'
          ? []
          : listOf(obj.options)
              .slice(0, 8)
              .map((o, idx) => {
                const rec = recordOf(o);
                return {
                  id: String(rec.id || String.fromCharCode(65 + idx))
                    .trim()
                    .slice(0, 8),
                  text: String(rec.text || '')
                    .trim()
                    .slice(0, 2000),
                };
              })
              .filter((o) => o.text);
    if ((type === 'single' || type === 'multiple') && options.length < 2) continue;
    const rawAnswers = listOf(obj.answers)
      .map((a) => String(a).trim())
      .filter(Boolean);
    const answers =
      type === 'boolean'
        ? [['b', 'false', '错误', '错'].includes((rawAnswers[0] || '').toLowerCase()) ? 'B' : 'A']
        : rawAnswers.length
          ? rawAnswers.slice(0, 8)
          : type === 'text'
            ? ['请结合资料要点作答']
            : [options[0].id];
    normalized.push({
      id: randomUUID(),
      courseId,
      type,
      title,
      options,
      answers,
      explanation: String(obj.explanation || '')
        .trim()
        .slice(0, 4000),
      active: true,
    });
  }
  if (!normalized.length) {
    throw new HttpError(502, 'AI_INVALID_RESPONSE', '模型返回的试题缺少有效题干或选项，请重试');
  }
  const distributed = distributePointsTo100(normalized).map((q) => questionInput.parse(q));
  return { model: provider.model, items: distributed };
}

async function assistReview(
  db: Queryable & Database,
  config: Config,
  tenantId: string,
  input: z.infer<typeof assistBody>,
) {
  const provider = await loadProvider(db, config, tenantId, 'evaluation');
  if (input.resource === 'exam-attempts') {
    const row = (
      await db.query('SELECT * FROM exam_attempts WHERE tenant_id=$1 AND id=$2', [tenantId, input.recordId])
    ).rows[0];
    if (!row) throw missing();
    const paper = recordOf(row.paper);
    const answersMap = recordOf(row.answers);
    const textQuestions = listOf(paper.questions)
      .map((q) => recordOf(q))
      .filter((q) => q.type === 'text');
    if (!textQuestions.length) throw bad('该答卷没有需要评阅的主观问答题');

    const promptPayload = textQuestions.map((q) => ({
      id: String(q.id || ''),
      maxPoints: Number(q.points) || 0,
      title: String(q.title || ''),
      referenceAnswer: listOf(q.answers).map(String).join('；'),
      explanation: String(q.explanation || ''),
      learnerAnswer:
        listOf(answersMap[String(q.id || '')])
          .map(String)
          .join('\n') || '（未作答）',
    }));
    const system = [
      '你是客观严谨的企业考试阅卷助手。请对照每道主观题的参考答案与满分值，为学员作答给出建议得分与简明评语。',
      '未作答或完全偏题给 0 分；不得超过题目 maxPoints。只输出合法 JSON，不要 Markdown：',
      '{"grades":[{"id":"题目ID","score":整数,"comment":"不超过60字的扣分或得分依据"}],"summary":"不超过80字的整卷主观题总评"}',
    ].join('\n');
    const userText = JSON.stringify({ questions: promptPayload });
    const rawReply = await callModel(config, provider, system, userText, { maxOutputTokens: 2048 });
    await recordUsage(db, {
      tenantId,
      category: 'llm',
      provider: 'openai-compatible',
      model: provider.model,
      characters: rawReply.length + userText.length,
    });
    const parsed = recordOf(parseModelJson(rawReply));
    const grades: Record<string, { score: number; comment: string }> = {};
    const gradeList = listOf(parsed.grades).map((g) => recordOf(g));
    for (const q of promptPayload) {
      const hit = gradeList.find((g) => String(g.id || '') === q.id);
      const rawScore = Number(hit?.score ?? 0);
      const clamped = Number.isFinite(rawScore)
        ? Math.max(0, Math.min(q.maxPoints, Math.round(rawScore)))
        : 0;
      grades[q.id] = {
        score: q.learnerAnswer === '（未作答）' ? 0 : clamped,
        comment: String(hit?.comment || '').slice(0, 200),
      };
    }
    return {
      resource: 'exam-attempts' as const,
      model: provider.model,
      grades,
      summary: String(parsed.summary || '').slice(0, 300),
    };
  }

  const session = (
    await db.query('SELECT * FROM training_sessions WHERE tenant_id=$1 AND id=$2', [tenantId, input.recordId])
  ).rows[0];
  if (!session) throw missing();
  const ver = (
    await db.query('SELECT content FROM course_versions WHERE tenant_id=$1 AND course_id=$2 AND version=$3', [
      tenantId,
      session.course_id,
      session.course_version,
    ])
  ).rows[0];
  const course = recordOf(ver?.content);
  const messages = (
    await db.query(
      'SELECT speaker,text,transcript FROM training_messages WHERE tenant_id=$1 AND session_id=$2 ORDER BY created_at,id',
      [tenantId, session.id],
    )
  ).rows;
  const dialogue = messages
    .map((m) => `${m.speaker === 'ai' ? '客户' : '学员'}：${String(m.transcript || m.text || '')}`)
    .join('\n');
  const system = [
    '你是企业实战训练复核导师。请对照模拟角色、训练目标与评价标准，为学员训练记录给出建议分数（0-100整数）、是否建议通过及具体改进评语。',
    '只输出合法 JSON，不要 Markdown：{"score":0-100整数,"passed":true或false,"feedback":"150字以内的亮点与改进建议"}',
  ].join('\n');
  const userText = JSON.stringify({
    role: String(course.role || ''),
    objective: String(course.objective || ''),
    rubric: String(course.rubric || ''),
    dialogue: dialogue.slice(0, 20000),
  });
  const rawReply = await callModel(config, provider, system, userText, { maxOutputTokens: 1500 });
  await recordUsage(db, {
    tenantId,
    category: 'llm',
    provider: 'openai-compatible',
    model: provider.model,
    characters: rawReply.length + userText.length,
  });
  const parsed = recordOf(parseModelJson(rawReply));
  const rawScore = Number(parsed.score);
  if (!Number.isFinite(rawScore)) {
    throw new HttpError(502, 'AI_INVALID_RESPONSE', '模型未返回可解析的建议分数，请重试');
  }
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));
  return {
    resource: 'training' as const,
    model: provider.model,
    score,
    passed: typeof parsed.passed === 'boolean' ? parsed.passed : score >= 80,
    feedback: String(parsed.feedback || '请结合评价标准补充改进意见。').slice(0, 2000),
  };
}

export async function registerAIExamEval(app: FastifyInstance, db: Database, config: Config) {
  app.post('/api/tenants/:tenantId/courses/:id/questions/batch', async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    const input = batchBody.parse(req.body);
    return saveQuestionBatch(db, a, pathId(req.params), input.questions, req.headers['if-match']);
  });

  app.post('/api/orgs/:orgId/courses/:id/questions/batch', async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = batchBody.parse(req.body);
    return saveQuestionBatch(db, actorForOrg(req.actor!, orgId), pathId(req.params), input.questions);
  });

  app.post('/api/tenants/:tenantId/courses/:id/questions/generate', async (req) => {
    const a = requireTenant(req);
    requireContent(a);
    const input = generateBody.parse(req.body);
    return generateExamQuestions(db, config, a.tenantId, pathId(req.params), input);
  });

  app.post('/api/orgs/:orgId/courses/:id/questions/generate', async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = generateBody.parse(req.body);
    return generateExamQuestions(db, config, orgId, pathId(req.params), input);
  });

  app.post('/api/tenants/:tenantId/ai/assist-review', async (req) => {
    const a = requireTenant(req);
    requireAdmin(a);
    const input = assistBody.parse(req.body);
    return assistReview(db, config, a.tenantId, input);
  });
}
