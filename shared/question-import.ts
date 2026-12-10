import { randomId } from './random-id.ts';

export type QuestionType = 'single' | 'multiple' | 'boolean' | 'fill' | 'text';

export type ImportedQuestion = {
  id: string;
  courseId: string;
  type: QuestionType;
  title: string;
  options: { id: string; text: string }[];
  answers: string[];
  explanation: string;
  points: number;
  active: boolean;
};

export const SAMPLE_QUESTION_TEMPLATE = `[单选|30分] 按照首问接待标准，新客户咨询应在多长时间内首次响应？
A. 30 秒内
B. 10 分钟内
C. 当天内即可
答案：A
解析：首问接待要求 30 秒内主动响应并确认客户称呼与来意。

[多选|30分] 面对客户提出价格顾虑时，符合规范的做法有哪些？
A. 先复述确认客户的使用人数与上线周期需求
B. 从实施周期、售后响应与安全合规角度拆解综合价值
C. 口头承诺赠送合同外定制开发模块
答案：A,B
解析：严禁口头承诺合同未载明的定制功能或条款。

[判断|20分] 无法当场确认排期的事项，只需回复“后续再联系”，无需给出明确反馈时间点。
答案：错
解析：无法当场拍板的事项必须给出明确的跟进人与反馈时间点。

[问答|20分] 请用两到三句话写出当客户说“你们报价太高”时你的标准回应话术。
答案：理解您对预算的关注，我们先确认一下团队使用规模和上线预期，为您匹配最合适的方案并说明售后保障。
解析：考察共情回应、需求确认与价值引导三要素。`;

const TYPE_ALIASES: Record<string, QuestionType> = {
  single: 'single',
  单选: 'single',
  单选题: 'single',
  multiple: 'multiple',
  多选: 'multiple',
  多选题: 'multiple',
  boolean: 'boolean',
  判断: 'boolean',
  判断题: 'boolean',
  fill: 'fill',
  填空: 'fill',
  填空题: 'fill',
  text: 'text',
  问答: 'text',
  问答题: 'text',
  简答: 'text',
  简答题: 'text',
};

export function distributePointsTo100<T extends object>(items: T[]): (T & { points: number })[] {
  if (!items.length) return [];
  const base = Math.floor(100 / items.length);
  const remainder = 100 - base * items.length;
  return items.map((item, idx) => ({
    ...item,
    points: base + (idx < remainder ? 1 : 0),
  }));
}

function normalizeBooleanAnswer(raw: string, options: { id: string; text: string }[]): string {
  const v = raw.trim().toLowerCase();
  const hasTrueId = options.some((o) => o.id === 'true');
  const truthy = ['a', 'true', '对', '正确', '是', '√', '1'].includes(v);
  if (hasTrueId) return truthy ? 'true' : 'false';
  return truthy ? options[0]?.id || 'A' : options[1]?.id || 'B';
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === delimiter && !quoted) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function tryParseTabular(raw: string, courseId: string): ImportedQuestion[] | null {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return null;
  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const firstCols = parseCsvLine(lines[0], delimiter);
  const hasHeader =
    firstCols.length >= 4 && (firstCols[0].includes('题型') || firstCols[0].toLowerCase() === 'type');
  const firstType = TYPE_ALIASES[firstCols[0]];
  if (!hasHeader && (!firstType || firstCols.length < 4)) return null;

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const parsed: ImportedQuestion[] = [];
  let needsAutoPoints = false;

  for (const line of dataLines) {
    const cols = parseCsvLine(line, delimiter);
    if (cols.length < 4)
      throw new Error(`表格行字段不足（需包含：题型,题干,选项,答案[,分值,解析]）：${line}`);
    const type = TYPE_ALIASES[cols[0]];
    if (!type) throw new Error(`无法识别题型「${cols[0]}」`);
    const title = cols[1].trim();
    if (!title) throw new Error('存在空题干');
    const rawOpts = cols[2].trim();
    const rawAns = cols[3].trim();
    const rawPts = Number(cols[4]);
    if (!Number.isInteger(rawPts) || rawPts <= 0) needsAutoPoints = true;
    const explanation = (cols[5] || '').trim();

    let options: { id: string; text: string }[] = [];
    if (type === 'boolean') {
      options = [
        { id: 'A', text: '正确' },
        { id: 'B', text: '错误' },
      ];
    } else if (type === 'single' || type === 'multiple') {
      options = rawOpts
        .split('|')
        .map((part, idx) => {
          const m = /^([A-L])[.:：、\s]+(.*)$/i.exec(part.trim());
          return m
            ? { id: m[1].toUpperCase(), text: m[2].trim() }
            : { id: String.fromCharCode(65 + idx), text: part.trim() };
        })
        .filter((o) => o.text);
      if (options.length < 2) throw new Error(`题目「${title.slice(0, 20)}」至少需要 2 个选项`);
    }

    const answers =
      type === 'boolean'
        ? [normalizeBooleanAnswer(rawAns, options)]
        : type === 'single'
          ? [rawAns.toUpperCase().trim().slice(0, 1)]
          : type === 'multiple'
            ? rawAns
                .split(/[|,，、\s]+/)
                .map((a) => a.toUpperCase().trim())
                .filter(Boolean)
            : [rawAns];
    if (!answers.length || !answers[0]) throw new Error(`题目「${title.slice(0, 20)}」缺少标准答案`);

    parsed.push({
      id: randomId(),
      courseId,
      type,
      title,
      options,
      answers,
      explanation,
      points: Number.isInteger(rawPts) && rawPts > 0 ? rawPts : 0,
      active: true,
    });
  }
  return needsAutoPoints ? distributePointsTo100(parsed) : parsed;
}

export function parseBatchQuestions(raw: string, courseId: string): ImportedQuestion[] {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('请粘贴试题内容后再解析');

  const tabular = tryParseTabular(trimmed, courseId);
  if (tabular) return tabular;

  const blocks = trimmed
    .split(/\r?\n\s*\r?\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
  const out: ImportedQuestion[] = [];
  let needsAutoPoints = false;

  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const headMatch = /^(?:\d+[.、)\s]*)?[【[]([^\]】]+)[】\]]\s*(.+)$/.exec(lines[0]);
    if (!headMatch) {
      throw new Error(`首行格式需为「[单选|20分] 题干内容」，实际为：${lines[0].slice(0, 40)}`);
    }
    const metaParts = headMatch[1].split(/[|｜/\s]+/).filter(Boolean);
    const type = TYPE_ALIASES[metaParts[0]];
    if (!type) throw new Error(`无法识别题型「${metaParts[0]}」`);
    const ptPart = metaParts.find((p) => /\d+/.test(p));
    const parsedPts = ptPart ? Number(/(\d+)/.exec(ptPart)?.[1]) : 0;
    if (!Number.isInteger(parsedPts) || parsedPts <= 0) needsAutoPoints = true;
    const title = headMatch[2].trim();

    const options: { id: string; text: string }[] = [];
    let rawAnswer = '';
    let explanation = '';

    for (const line of lines.slice(1)) {
      const ansMatch = /^(?:参考)?答案\s*[:：]\s*(.+)$/.exec(line);
      if (ansMatch) {
        rawAnswer = ansMatch[1].trim();
        continue;
      }
      const expMatch = /^解析\s*[:：]\s*(.+)$/.exec(line);
      if (expMatch) {
        explanation = expMatch[1].trim();
        continue;
      }
      const optMatch = /^([A-L])\s*[.、:：)]\s*(.+)$/i.exec(line);
      if (optMatch) {
        options.push({ id: optMatch[1].toUpperCase(), text: optMatch[2].trim() });
      }
    }

    const finalOptions =
      type === 'boolean' && options.length < 2
        ? [
            { id: 'A', text: '正确' },
            { id: 'B', text: '错误' },
          ]
        : options;

    if ((type === 'single' || type === 'multiple') && finalOptions.length < 2) {
      throw new Error(`题目「${title.slice(0, 20)}」至少需要 2 个选项（如 A. ... / B. ...）`);
    }
    if (!rawAnswer) {
      throw new Error(`题目「${title.slice(0, 20)}」缺少「答案：...」行`);
    }

    const answers =
      type === 'boolean'
        ? [normalizeBooleanAnswer(rawAnswer, finalOptions)]
        : type === 'single'
          ? [rawAnswer.toUpperCase().trim().slice(0, 1)]
          : type === 'multiple'
            ? rawAnswer
                .split(/[,，、|\s]+/)
                .map((a) => a.toUpperCase().trim())
                .filter(Boolean)
                .flatMap((token) => (/^[A-L]{2,}$/.test(token) ? token.split('') : [token]))
            : [rawAnswer];

    out.push({
      id: randomId(),
      courseId,
      type,
      title,
      options: finalOptions,
      answers,
      explanation,
      points: parsedPts > 0 ? parsedPts : 0,
      active: true,
    });
  }

  return needsAutoPoints ? distributePointsTo100(out) : out;
}
