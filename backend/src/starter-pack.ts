import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DSL_VERSION, normalizeElement } from '@openmaic/dsl';
import type { Database } from './db.ts';
import { orgFromRequest } from './orgs.ts';
import { actorForOrg } from './tasks-shared.ts';
import { persistCourse } from './admin/courses-tasks.ts';
import { courseInput, questionInput } from './schemas.ts';

const MANUAL_TEXT = `# 新员工客户接待与异议处理标准手册

## 一、首问接待三步法
1. **30 秒内主动响应**：确认客户称呼与来意，不让客户重复描述同一问题。
2. **先复述需求再给方案**：用一句话确认客户的业务场景、人数规模与上线周期。
3. **明确下一步时间点**：无法当场拍板的事项，必须给出明确的跟进人与反馈时间。

## 二、常见价格异议应对话术
- 当客户提出「比竞品贵」时，禁止直接承诺打折或贬低友商。
- 先拆解总拥有成本（实施周期、售后服务响应、数据安全合规），再匹配对应版本方案。

## 三、服务合规红线
- 严禁口头承诺合同未载明的定制功能、退款条款或交付排期。`;

export async function registerStarterPack(app: FastifyInstance, db: Database) {
  app.post('/api/orgs/:orgId/starter-pack', async (req) => {
    const { orgId } = await orgFromRequest(req, db, 'manager');
    const tag = createHash('sha256').update(orgId).digest('hex').slice(0, 12);
    const learnId = `starter-learn-${tag}`;
    const existing = (await db.query('SELECT 1 FROM courses WHERE tenant_id=$1 AND id=$2', [orgId, learnId]))
      .rows.length;
    if (existing) return { imported: false, courses: 0, questions: 0, knowledge: 0 };

    const actor = actorForOrg(req.actor!, orgId);
    const knowledgeId = `starter-doc-${tag}`;
    const trainId = `starter-train-${tag}`;
    const examId = `starter-exam-${tag}`;
    const stageId = `stage-${tag}`;
    const slideSceneId = `scene-slide-${tag}`;
    const quizSceneId = `scene-quiz-${tag}`;
    const bytes = Buffer.byteLength(MANUAL_TEXT, 'utf8');
    const sha256 = createHash('sha256').update(MANUAL_TEXT).digest('hex');

    await db.query(
      `INSERT INTO knowledge(id,tenant_id,name,category,size,mime,status,text_content,sha256)
       VALUES($1,$2,$3,$4,$5,'text/markdown','ready',$6,$7)
       ON CONFLICT(id) DO NOTHING`,
      [knowledgeId, orgId, '客户接待与异议处理手册.md', '客户服务', bytes, MANUAL_TEXT, sha256],
    );

    const bareReq = { headers: {} } as FastifyRequest;
    const now = Date.now();
    const classroom = {
      dslVersion: DSL_VERSION,
      stage: { id: stageId, name: '新员工客户接待必修课', createdAt: now, updatedAt: now },
      scenes: [
        {
          id: slideSceneId,
          stageId,
          type: 'slide' as const,
          title: '首问接待三步法核心要点',
          order: 1,
          actions: [
            {
              id: `act-1-${tag}`,
              type: 'speech' as const,
              text: '欢迎来到新员工客户接待必修课。本节我们掌握首问接待最关键的三个动作：快速响应、复述确认需求、明确后续时间点。',
            },
            {
              id: `act-2-${tag}`,
              type: 'speech' as const,
              text: '遇到客户比较价格时，请记住先对齐业务价值与交付保障，不要第一时间陷入单纯折扣谈判。',
            },
          ],
          content: {
            type: 'slide' as const,
            canvas: {
              id: `canvas-${tag}`,
              viewportSize: 1000,
              viewportRatio: 0.5625,
              theme: {
                backgroundColor: '#ffffff',
                themeColors: ['#246bfe'],
                fontColor: '#172238',
                fontName: 'Microsoft YaHei',
                outline: { color: '#246bfe', width: 1, style: 'solid' as const },
                shadow: { h: 0, v: 0, blur: 0, color: '#000000' },
              },
              background: { type: 'solid' as const, color: '#f8fafc' },
              elements: [
                normalizeElement({
                  id: `el-title-${tag}`,
                  type: 'text',
                  left: 72,
                  top: 64,
                  width: 856,
                  height: 84,
                  content: '<p><strong>首问接待三步法与服务规范</strong></p>',
                  defaultFontName: 'Microsoft YaHei',
                  defaultColor: '#172238',
                }),
                normalizeElement({
                  id: `el-body-${tag}`,
                  type: 'text',
                  left: 72,
                  top: 176,
                  width: 856,
                  height: 280,
                  content:
                    '<p>1. 30 秒内主动响应，确认客户称呼与核心诉求</p><p>2. 先复述客户场景与规模，再给出匹配方案</p><p>3. 严守合规红线，不口头承诺合同外排期与条款</p>',
                  defaultFontName: 'Microsoft YaHei',
                  defaultColor: '#334155',
                }),
              ],
            },
          },
        },
        {
          id: quizSceneId,
          stageId,
          type: 'quiz' as const,
          title: '随堂巩固：异议应对自测',
          order: 2,
          actions: [
            {
              id: `act-3-${tag}`,
              type: 'speech' as const,
              text: '下面通过一道随堂练习检验一下刚才学到的价格异议应对原则。',
            },
          ],
          content: {
            type: 'quiz' as const,
            questions: [
              {
                id: `qz-1-${tag}`,
                type: 'single' as const,
                question: '客户首次提出“你们比其他家贵”时，最稳妥的第一步回应是什么？',
                options: [
                  { value: 'A', label: '立即承诺向领导申请最低折扣留住客户' },
                  { value: 'B', label: '先确认客户关注的实施保障与服务范围，再拆解综合价值' },
                  { value: 'C', label: '直接指出竞品存在严重缺陷' },
                ],
                answer: ['B'],
                analysis: '先复述确认需求并拆解总拥有成本与服务价值，避免违规口头承诺或贬低友商。',
              },
            ],
          },
        },
      ],
    };

    const learnBody = courseInput.parse({
      id: learnId,
      title: '【示例】新员工客户接待必修课',
      summary: '结合图文手册与 AI 互动课堂，快速掌握首问接待三步法与服务合规红线。',
      kind: 'learn',
      category: '客户服务',
      cover: '/assets/course-communication.webp',
      duration: 20,
      lessons: [
        { id: `lesson-doc-${tag}`, title: '标准接待流程与红线速览', format: '文档', content: MANUAL_TEXT },
        { id: slideSceneId, title: '首问接待三步法核心要点', format: 'AI课堂', content: slideSceneId },
        { id: quizSceneId, title: '随堂巩固：异议应对自测', format: 'AI课堂', content: quizSceneId },
      ],
      knowledgeIds: [knowledgeId],
      classroom,
      trainingMode: '人机训练',
      role: '',
      objective: '',
      rubric: '',
      examPass: 80,
      examMinutes: 30,
      examAttempts: 3,
    });
    await persistCourse(db, actor, bareReq, { ...learnBody, publish: true }, learnId, true);

    const trainBody = courseInput.parse({
      id: trainId,
      title: '【示例】客户价格异议实战对练',
      summary: '模拟应对预算敏感型企业采购负责人，演练需求复述与价值拆解话术。',
      kind: 'train',
      category: '营销拓展',
      cover: '/assets/ai-training-cover.jpg',
      duration: 15,
      lessons: [],
      knowledgeIds: [knowledgeId],
      trainingMode: '人机训练',
      role: '对预算敏感的企业采购负责人王经理',
      objective: '在不违规承诺折扣的前提下，探明客户团队规模与上线时间，并清晰阐述售后服务价值。',
      rubric: '需求复述确认 35%；价值拆解清晰度 40%；合规表达无违规承诺 25%。',
      examPass: 80,
      examMinutes: 30,
      examAttempts: 3,
    });
    await persistCourse(db, actor, bareReq, { ...trainBody, publish: true }, trainId, true);

    const examBody = courseInput.parse({
      id: examId,
      title: '【示例】客户服务规范通关考试',
      summary: '检验首问响应时效、价格异议处理原则与合规红线掌握情况（满分 100 分）。',
      kind: 'exam',
      category: '客户服务',
      cover: '/assets/course-analysis.webp',
      duration: 20,
      lessons: [],
      knowledgeIds: [knowledgeId],
      trainingMode: '人机训练',
      role: '',
      objective: '',
      rubric: '',
      examPass: 80,
      examMinutes: 20,
      examAttempts: 3,
    });
    await persistCourse(db, actor, bareReq, { ...examBody, publish: false }, examId, true);

    const rawQuestions = [
      {
        id: `q1-${tag}`,
        courseId: examId,
        type: 'single' as const,
        title: '按照首问接待标准，新客户咨询应在多长时间内首次响应？',
        options: [
          { id: 'A', text: '30 秒内' },
          { id: 'B', text: '10 分钟内' },
          { id: 'C', text: '当天内即可' },
        ],
        answers: ['A'],
        explanation: '首问接待要求 30 秒内主动响应并确认客户称呼与来意。',
        points: 30,
        active: true,
      },
      {
        id: `q2-${tag}`,
        courseId: examId,
        type: 'multiple' as const,
        title: '面对客户提出价格顾虑时，符合规范的做法有哪些？',
        options: [
          { id: 'A', text: '先复述确认客户的使用人数与上线周期需求' },
          { id: 'B', text: '从实施周期、售后响应与安全合规角度拆解综合价值' },
          { id: 'C', text: '口头承诺赠送合同外定制开发模块' },
        ],
        answers: ['A', 'B'],
        explanation: '严禁口头承诺合同未载明的定制功能或条款。',
        points: 30,
        active: true,
      },
      {
        id: `q3-${tag}`,
        courseId: examId,
        type: 'boolean' as const,
        title: '无法当场确认排期的事项，只需回复“后续再联系”，无需给出明确反馈时间点。',
        options: [
          { id: 'true', text: '正确' },
          { id: 'false', text: '错误' },
        ],
        answers: ['false'],
        explanation: '无法当场拍板的事项必须给出明确的跟进人与反馈时间点。',
        points: 20,
        active: true,
      },
      {
        id: `q4-${tag}`,
        courseId: examId,
        type: 'text' as const,
        title: '请用两到三句话写出当客户说“你们报价太高”时你的标准回应话术。',
        options: [],
        answers: [
          '理解您对预算的关注，我们先确认一下团队使用规模和上线预期，为您匹配最合适的方案并说明售后保障。',
        ],
        explanation: '考察共情回应 + 需求确认 + 价值引导三要素。',
        points: 20,
        active: true,
      },
    ];
    for (const item of rawQuestions) {
      const parsed = questionInput.parse(item);
      await db.query('INSERT INTO questions(id,tenant_id,course_id,data) VALUES($1,$2,$3,$4)', [
        parsed.id!,
        orgId,
        examId,
        JSON.stringify(parsed),
      ]);
    }
    await persistCourse(db, actor, bareReq, { ...examBody, publish: true }, examId, false);

    return { imported: true, courses: 3, questions: rawQuestions.length, knowledge: 1 };
  });
}
