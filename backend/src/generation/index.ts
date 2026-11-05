import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config.ts';
import type { Database, Queryable, Row } from '../db.ts';
import { actorForOrg } from '../tasks-shared.ts';
import { orgFromRequest } from '../orgs.ts';
import { bad, conflict, HttpError, missing } from '../errors.ts';
import { callModel, loadProvider } from '../ai-provider.ts';
import { pathId } from '../schemas.ts';
import { listOf, type RecordValue } from '../json-value.ts';

/**
 * 生成结果来自模型输出，形状只由提示词约束，不由类型约束。以前整条链路写 `any`，读哪个键都不会报错，
 * 拼错一个键名就静静变成 undefined 进库。下面这个收窄函数只做一件事：未知就是未知，取值时显式承认它。
 * 语义与原来完全一致——原来 `scene.id || randomUUID()` 的短路顺序、`content: scene.id || ''` 用的是原值
 * 而不是补出来的 uuid，都保留下来。
 * 这里不用 json-value 的 recordOf：classroom 整份原样入库，顶层是数组时也要照原样传下去，
 * 而 recordOf 会把数组收成空对象。数组的展开仍用 listOf。
 */
const asRecord = (value: unknown): RecordValue =>
  value && typeof value === 'object' ? (value as RecordValue) : {};

export const generationKinds = ['course_outline', 'classroom', 'task', 'operation', 'report'] as const;
type RunRow = Row;

const inputSchema = z.object({
  kind: z.enum(generationKinds),
  courseId: z.string().min(1).optional(),
  requirement: z.string().trim().max(10000).default(''),
  knowledgeIds: z.array(z.string().min(1)).max(20).default([]),
  language: z.enum(['zh-CN', 'en-US']).default('zh-CN'),
  taskDraft: z.record(z.string(), z.unknown()).optional(),
  reportInput: z.record(z.string(), z.unknown()).optional(),
});

const reviewSchema = z.object({ revision: z.number().int().positive(), output: z.unknown() });
const commandSchema = z.object({
  commandId: z.string().min(1),
  revision: z.number().int().positive(),
  action: z.enum(['confirm', 'retry', 'cancel', 'apply']),
});

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const parseOutput = (text: string) => {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    return { text: text.trim() };
  }
};

const publicRun = (row: RunRow, detail = false) => ({
  id: row.id,
  kind: row.kind,
  courseId: row.course_id ?? null,
  state: row.state,
  revision: row.revision,
  error: row.error,
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  ...(detail
    ? {
        input: row.input,
        output: row.checkpoint?.output ?? null,
        checkpoint: row.checkpoint,
      }
    : {}),
});

async function getRun(tx: Queryable, tenantId: string, id: string, lock = false) {
  const row = (
    await tx.query(`SELECT * FROM generation_runs WHERE tenant_id=$1 AND id=$2${lock ? ' FOR UPDATE' : ''}`, [
      tenantId,
      id,
    ])
  ).rows[0];
  if (!row) throw missing();
  return row;
}

async function addEvent(tx: Queryable, tenantId: string, runId: string, state: string, detail: string) {
  await tx.query('INSERT INTO generation_events(tenant_id,run_id,state,detail) VALUES($1,$2,$3,$4)', [
    tenantId,
    runId,
    state,
    detail,
  ]);
}

async function snapshotKnowledge(tx: Queryable, tenantId: string, ids: string[]) {
  const materials: { id: string; name: string; text: string }[] = [];
  let length = 0;
  for (const id of [...new Set(ids)]) {
    const row = (
      await tx.query('SELECT id,name,text_content,status FROM knowledge WHERE tenant_id=$1 AND id=$2', [
        tenantId,
        id,
      ])
    ).rows[0];
    if (!row || row.status !== 'ready' || !String(row.text_content ?? '').trim())
      throw bad('资料不存在、未解析完成或已归档');
    length += String(row.text_content).length;
    materials.push({ id: row.id, name: row.name, text: row.text_content });
  }
  if (length > 100000) throw bad('所选资料正文总量超过10万字符，请拆分需求');
  return materials;
}

const promptFor = (input: z.infer<typeof inputSchema>, materials: { name: string; text: string }[]) => {
  const context = materials
    .map((m) => `## ${m.name}\n${m.text}`)
    .join('\n\n')
    .slice(0, 120000);
  const system = `你是企业培训内容生成器。只返回合法 JSON，不要 Markdown。产物类型：${input.kind}。输出语言：${input.language}。`;
  const user = JSON.stringify({
    requirement: input.requirement,
    taskDraft: input.taskDraft,
    reportInput: input.reportInput,
    knowledge: context,
  });
  return { system, user };
};

async function generateRun(db: Database, config: Config, run: RunRow) {
  const provider = await loadProvider(db, config, run.tenant_id);
  const input = run.input as z.infer<typeof inputSchema>;
  const materials = input.knowledgeIds?.length
    ? await snapshotKnowledge(db, run.tenant_id, input.knowledgeIds)
    : [];
  const prompt = promptFor(input, materials);
  const text = await callModel(config, provider, prompt.system, prompt.user, { maxOutputTokens: 8192 });
  return parseOutput(text);
}

export async function runGenerationStep(db: Database, config: Config): Promise<boolean> {
  const token = randomUUID();
  const run = await db.transaction<RunRow | null>(async (tx) => {
    const expired = (
      await tx.query(
        "UPDATE generation_runs SET state='paused',error='生成租约已过期，请人工重试',lease_token=NULL,lease_until=NULL,revision=revision+1,updated_at=now() WHERE state='running' AND lease_until<now() RETURNING tenant_id,id",
      )
    ).rows;
    for (const row of expired) await addEvent(tx, row.tenant_id, row.id, 'paused', '执行租约已过期');
    const row = (
      await tx.query(
        "SELECT * FROM generation_runs WHERE state='queued' ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED",
      )
    ).rows[0];
    if (!row) return null;
    await tx.query(
      "UPDATE generation_runs SET state='running',lease_token=$1,lease_until=now()+interval '5 minutes',updated_at=now() WHERE tenant_id=$2 AND id=$3",
      [token, row.tenant_id, row.id],
    );
    return { ...(row as RunRow), state: 'running' };
  });
  if (!run) return false;
  try {
    const output = await generateRun(db, config, run);
    await db.transaction(async (tx) => {
      const saved = await tx.query(
        "UPDATE generation_runs SET state='awaiting_review',checkpoint=jsonb_set(checkpoint,'{output}',$1::jsonb,true),revision=revision+1,lease_token=NULL,lease_until=NULL,error=NULL,updated_at=now() WHERE tenant_id=$2 AND id=$3 AND lease_token=$4 RETURNING id",
        [JSON.stringify(output), run.tenant_id, run.id, token],
      );
      if (saved.rows.length)
        await addEvent(tx, run.tenant_id, run.id, 'awaiting_review', '生成完成，等待人工确认');
    });
  } catch (error) {
    const message = error instanceof HttpError ? error.message : '生成失败，请检查模型服务后重试';
    await db.transaction(async (tx) => {
      const saved = await tx.query(
        "UPDATE generation_runs SET state='paused',error=$1,lease_token=NULL,lease_until=NULL,revision=revision+1,updated_at=now() WHERE tenant_id=$2 AND id=$3 AND lease_token=$4 RETURNING id",
        [message, run.tenant_id, run.id, token],
      );
      if (saved.rows.length) await addEvent(tx, run.tenant_id, run.id, 'paused', message);
    });
  }
  return true;
}

async function applyRun(tx: Queryable, run: RunRow) {
  const output = run.checkpoint?.output ?? {};
  const input = run.input as z.infer<typeof inputSchema>;
  if (run.kind === 'course_outline') {
    const courseId = run.course_id ?? randomUUID();
    const title = String(output.title || input.requirement.slice(0, 80) || 'AI 生成课程').slice(0, 160);
    const data = {
      id: courseId,
      tenantId: run.tenant_id,
      title,
      summary: String(output.summary || ''),
      kind: output.kind === 'exam' || output.kind === 'train' ? output.kind : 'learn',
      category: String(output.category || 'AI生成'),
      status: 'draft',
      version: 1,
      lessons: Array.isArray(output.lessons)
        ? output.lessons
        : [{ id: randomUUID(), title: '课程导论', format: '文档', content: String(output.content || '') }],
      knowledgeIds: input.knowledgeIds,
      updatedAt: new Date().toISOString(),
    };
    await tx.query(
      "INSERT INTO courses(id,tenant_id,title,kind,category,status,version,data,origin) VALUES($1,$2,$3,$4,$5,'draft',1,$6,'ai') ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data,title=EXCLUDED.title,updated_at=now()",
      [courseId, run.tenant_id, data.title, data.kind, data.category, JSON.stringify(data)],
    );
    return { courseId };
  }
  if (run.kind === 'classroom') {
    const courseId = run.course_id ?? randomUUID();
    const classroom = asRecord(output.classroom ?? output);
    const scenes = listOf(classroom.scenes);
    const lessons = scenes.map((rawScene) => {
      const scene = asRecord(rawScene);
      return {
        id: scene.id || randomUUID(),
        title: scene.title || '互动课时',
        format: 'AI课堂',
        content: scene.id || '',
      };
    });
    await tx.query(
      "INSERT INTO courses(id,tenant_id,title,kind,category,status,version,data,origin) VALUES($1,$2,$3,'learn','AI课堂','draft',1,$4,'ai') ON CONFLICT(id) DO UPDATE SET data=$4,updated_at=now()",
      [
        courseId,
        run.tenant_id,
        String(output.title || 'AI互动课堂').slice(0, 160),
        JSON.stringify({
          id: courseId,
          tenantId: run.tenant_id,
          title: output.title || 'AI互动课堂',
          kind: 'learn',
          category: 'AI课堂',
          status: 'draft',
          version: 1,
          lessons,
          classroom,
          knowledgeIds: input.knowledgeIds,
        }),
      ],
    );
    for (const rawScene of scenes) {
      const scene = asRecord(rawScene);
      const questions = scene.type === 'quiz' ? listOf(asRecord(scene.content).questions) : [];
      if (!questions.length) continue;
      const answers = Object.fromEntries(
        questions.map((rawQuestion) => {
          const question = asRecord(rawQuestion);
          return [question.id as PropertyKey, question.answers ?? question.answer ?? []] as [
            PropertyKey,
            unknown,
          ];
        }),
      );
      const points = Object.fromEntries(
        questions.map((rawQuestion) => {
          const question = asRecord(rawQuestion);
          return [question.id as PropertyKey, Number(question.points ?? 1)] as [PropertyKey, number];
        }),
      );
      await tx.query(
        'INSERT INTO course_scene_answers(tenant_id,course_id,course_version,scene_id,answers,points) VALUES($1,$2,1,$3,$4,$5) ON CONFLICT DO UPDATE SET answers=EXCLUDED.answers,points=EXCLUDED.points',
        [run.tenant_id, courseId, scene.id, JSON.stringify(answers), JSON.stringify(points)],
      );
    }
    return { courseId };
  }
  if (run.kind === 'task') {
    const task = output.task ?? output;
    const courseIds = Array.isArray(task.courseIds) ? task.courseIds : [];
    const memberIds = Array.isArray(task.memberIds) ? task.memberIds : [];
    const id = randomUUID();
    await tx.query(
      "INSERT INTO tasks(id,tenant_id,title,description,start_date,due_date,sequential,status,origin) VALUES($1,$2,$3,$4,$5,$6,$7,'draft','ai')",
      [
        id,
        run.tenant_id,
        String(task.title || input.requirement || 'AI训练任务').slice(0, 80),
        String(task.description || ''),
        task.start || new Date().toISOString().slice(0, 10),
        task.due || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
        Boolean(task.sequential),
      ],
    );
    for (const [position, courseId] of courseIds.entries())
      await tx.query('INSERT INTO task_items(tenant_id,task_id,course_id,position) VALUES($1,$2,$3,$4)', [
        run.tenant_id,
        id,
        courseId,
        position,
      ]);
    for (const memberId of memberIds)
      await tx.query('INSERT INTO assignments(tenant_id,task_id,member_id) VALUES($1,$2,$3)', [
        run.tenant_id,
        id,
        memberId,
      ]);
    return { taskId: id };
  }
  if (run.kind === 'operation') {
    const current =
      (await tx.query('SELECT home_layout FROM tenants WHERE id=$1', [run.tenant_id])).rows[0]?.home_layout ??
      {};
    const layout = { ...current, ...(output.layout ?? output) };
    await tx.query('UPDATE tenants SET home_layout=$1 WHERE id=$2', [JSON.stringify(layout), run.tenant_id]);
    return { layout };
  }
  return { report: output };
}

export async function registerGeneration(app: FastifyInstance, db: Database, config: Config) {
  const route = (suffix: string) => `/api/orgs/:orgId/generation${suffix}`;
  app.get(route('/runs'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const q = z.object({ kind: z.enum(generationKinds).optional() }).parse(req.query);
    const rows = (
      await db.query(
        `SELECT * FROM generation_runs WHERE tenant_id=$1${q.kind ? ' AND kind=$2' : ''} ORDER BY created_at DESC LIMIT 100`,
        q.kind ? [orgId, q.kind] : [orgId],
      )
    ).rows;
    return { items: rows.map((r) => publicRun(r)) };
  });
  app.get(route('/runs/:id'), async (req) => {
    const { orgId } = await orgFromRequest(req, db);
    const id = pathId(req.params);
    const run = await getRun(db, orgId, id);
    const events = (
      await db.query(
        'SELECT id,state,detail,created_at FROM generation_events WHERE tenant_id=$1 AND run_id=$2 ORDER BY id',
        [orgId, id],
      )
    ).rows;
    return { ...publicRun(run, true), events };
  });
  app.post(route('/runs'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = inputSchema.parse(req.body);
    const requestKey = z.string().min(1).max(200).parse(req.headers['idempotency-key']);
    const actor = actorForOrg(req.actor!, orgId);
    return db.transaction(async (tx) => {
      const inputHash = hash(input);
      const prior = (
        await tx.query('SELECT * FROM generation_runs WHERE tenant_id=$1 AND request_key=$2', [
          orgId,
          requestKey,
        ])
      ).rows[0];
      if (prior) {
        if (prior.input_hash !== inputHash) throw conflict('同一幂等键不能用于不同生成请求');
        return publicRun(prior, true);
      }
      if (input.courseId) {
        const course = (
          await tx.query('SELECT id FROM courses WHERE tenant_id=$1 AND id=$2', [orgId, input.courseId])
        ).rows[0];
        if (!course) throw missing();
      }
      const materials = input.knowledgeIds.length
        ? await snapshotKnowledge(tx, orgId, input.knowledgeIds)
        : [];
      const row = (
        await tx.query(
          "INSERT INTO generation_runs(id,tenant_id,kind,actor_id,course_id,request_key,input_hash,input,state,checkpoint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'queued',$9) RETURNING *",
          [
            randomUUID(),
            orgId,
            input.kind,
            actor.accountId,
            input.courseId ?? null,
            requestKey,
            inputHash,
            JSON.stringify({ ...input, materials }),
            JSON.stringify({}),
          ],
        )
      ).rows[0];
      await addEvent(tx, orgId, row.id, 'queued', '生成请求已创建');
      return publicRun(row, true);
    });
  });
  app.put(route('/runs/:id/review'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = reviewSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const run = await getRun(tx, orgId, pathId(req.params), true);
      if (!['awaiting_review', 'paused'].includes(run.state) || run.revision !== input.revision)
        throw conflict('生成任务状态已变化，请刷新后编辑');
      const row = (
        await tx.query(
          "UPDATE generation_runs SET checkpoint=jsonb_set(checkpoint,'{output}',$1::jsonb,true),revision=revision+1,state='awaiting_review',error=NULL,updated_at=now() WHERE tenant_id=$2 AND id=$3 RETURNING *",
          [JSON.stringify(input.output), orgId, run.id],
        )
      ).rows[0];
      await addEvent(tx, orgId, run.id, 'awaiting_review', '人工修改已保存');
      return publicRun(row, true);
    });
  });
  app.post(route('/runs/:id/commands'), async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const input = commandSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const run = await getRun(tx, orgId, pathId(req.params), true);
      if (run.checkpoint?.lastCommand?.id === input.commandId) return publicRun(run, true);
      if (run.revision !== input.revision) throw conflict('生成任务已变化，请刷新后重试');
      let state = run.state;
      if (input.action === 'confirm') {
        if (state !== 'awaiting_review') throw conflict('任务不在审阅阶段');
        state = 'ready';
      } else if (input.action === 'retry') {
        if (state !== 'paused') throw conflict('只有暂停任务可以重试');
        state = 'queued';
      } else if (input.action === 'cancel') {
        if (['applied', 'cancelled'].includes(state)) throw conflict('当前任务不能取消');
        state = 'cancelled';
      } else if (input.action === 'apply') {
        if (state !== 'ready') throw conflict('请先确认生成结果');
        const result = await applyRun(tx, run);
        state = 'applied';
        run.checkpoint = { ...run.checkpoint, applied: result };
      }
      const checkpoint = { ...run.checkpoint, lastCommand: { id: input.commandId } };
      const row = (
        await tx.query(
          'UPDATE generation_runs SET state=$1,checkpoint=$2,revision=revision+1,error=NULL,updated_at=now() WHERE tenant_id=$3 AND id=$4 RETURNING *',
          [state, JSON.stringify(checkpoint), orgId, run.id],
        )
      ).rows[0];
      await addEvent(tx, orgId, run.id, state, `执行操作：${input.action}`);
      return publicRun(row, true);
    });
  });
  let stopping = false;
  let pending: Promise<unknown> | undefined;
  const tick = () => {
    if (stopping || pending) return;
    pending = runGenerationStep(db, config)
      .catch((error) => app.log.error(error, 'Generation worker failed'))
      .finally(() => {
        pending = undefined;
      });
  };
  const timer = setInterval(tick, 1000);
  timer.unref();
  app.addHook('onClose', async () => {
    stopping = true;
    clearInterval(timer);
    await pending;
  });
}
