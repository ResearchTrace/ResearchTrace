import { createEmptyComparison, createId, isResultSection, PLAN_CLAIM } from '../types';
import type { AnalysisInputSnapshot, ComparisonCellSource, ComparisonFields, ComparisonSynthesis, CrossPaperFinding, Evidence, GapCandidate, OutlineNode, Paper, Project, ReadingReview, ResearchMode, ReviewEvidence, StageMode } from '../types';
import { createAnalysisSnapshot } from './analysis-state';
import { isRecord, requestJson } from './llm';
import { linkQuote, matchPage, normalizeEvidenceText, MISSING } from './review';
import type { DocumentPageText } from './research-db';

export type PageMap = Record<string, DocumentPageText[]>;
export type Reviews = Record<string, ReadingReview>;
export const comparisonKeys = {
  research_question: 'researchQuestion', method: 'method', data: 'sample',
  conclusion: 'conclusion', limitations: 'limitation', extendable: 'extension',
} as const;
type WireKey = keyof typeof comparisonKeys;
type Row = Partial<Record<keyof ComparisonFields, ComparisonCellSource>>;
const keys = Object.keys(comparisonKeys) as WireKey[];
const usableText = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 4000) : '';
const reported = (text: string) => !!text && ![MISSING, '待补证'].includes(text);

export function combinedMode(modes: StageMode[]): StageMode {
  const sources = new Set(modes);
  return sources.size > 1 ? 'mixed' : modes[0] ?? 'local';
}

export const sourceName = (mode: StageMode) => mode === 'llm' ? 'LLM' : mode === 'mixed' ? 'LLM + 本地规则' : '本地规则';

function verifiedQuotes(paper: Paper, review: ReadingReview | undefined, pages: DocumentPageText[]) {
  return (review?.evidence ?? []).flatMap(item => {
    if (item.paperId !== paper.id || !reported(review?.[item.dimension] ?? '')) return [];
    const page = matchPage(item.snippet, pages, item.page);
    return page ? [{ ...item, page }] : [];
  });
}

export async function generateComparison(paperIds: string[], papers: Paper[], reviews: Reviews, pagesByPaper: PageMap, saved: Evidence[], signal?: AbortSignal, forceLocal = false) {
  const selected = papers.filter(p => paperIds.includes(p.id));
  if (!selected.length) throw new Error('请先选择本地全文论文。');
  const generatedAt = new Date().toISOString();
  const evidences = [...saved];
  const values: Record<string, ComparisonFields> = {};
  const sources: Record<string, Row> = {};
  // Batches keep the response within a typical model's completion window without dropping papers.
  for (let offset = 0; offset < selected.length; offset += 4) {
    signal?.throwIfAborted();
    const batch = selected.slice(offset, offset + 4);
    const input = batch.map(p => {
      const review = reviews[p.id];
      const quotes = verifiedQuotes(p, review, pagesByPaper[p.id] ?? []);
      const evidence = quotes.map(q => {
        const id = linkQuote(evidences, p.id, q.page, q.snippet, '文献对比依据', review?.mode ?? 'local');
        return { id, dimension: q.dimension, page: q.page, snippet: q.snippet, summary: review?.[q.dimension] ?? MISSING };
      });
      return { paper_id: p.id, title: p.title, evidence };
    });
    const sentIds = new Set(input.flatMap(row => row.evidence.map(item => item.id)));
    const sentEvidence = evidences.filter(item => sentIds.has(item.id));
    const inputSnapshot = createAnalysisSnapshot(batch, sentEvidence, selected.map(paper => paper.id));
    const result = !forceLocal && input.some(row => row.evidence.length) ? await requestJson(
      `生成六维文献对比。返回 {"papers":[{"paper_id":"输入原始 ID",${keys.map(k => `"${k}":{"value":"中文短句","paper_id":"同一原始 ID","page":1,"snippet":"连续原文"}`).join(',')}}]}。每行只用该论文所提供的 evidence，不得引用其他论文。每格从对应维度原样复制一条 snippet 和页码，不能翻译或修饰引文。研究问题、方法、样本/数据、主要结论、局限各一格。extendable 必须是依据 limitations 原文提出的待验证建议，不是论文结论。无依据的格直接填字符串“未报告”。每篇一行，不作数值排名。`, { papers: input }, signal) : undefined;
    const payload = result?.ok ? result.value : undefined;
    const rows = isRecord(payload) ? payload.papers : payload;
    for (const paper of batch) {
      const id = paper.id;
      const pages = pagesByPaper[id] ?? [];
      const quotes = input.find(item => item.paper_id === id)!.evidence;
      const row = Array.isArray(rows) ? rows.find(item => isRecord(item) && item.paper_id === id) : undefined;
      const fields = createEmptyComparison();
      const refs: Row = {};
      const metadata = { generatedAt, inputSnapshot, reviewStatus: 'pending' as const,
        verificationNote: '引文仅核对其在该论文页内可定位，概括与引文的语义对应关系尚未核验。' };
      for (const key of keys) {
        const field = comparisonKeys[key];
        const cell: unknown = isRecord(row) ? row[key] : undefined;
        const ref = isRecord(cell) && isRecord(cell.evidence) ? cell.evidence : cell;
        const snippet = isRecord(ref) && typeof ref.snippet === 'string' ? ref.snippet.trim() : '';
        const value = isRecord(cell) ? usableText(cell.value) : usableText(cell);
        const page = isRecord(ref) && ref.paper_id === id && (isRecord(cell) && (cell.paper_id ?? id) === id)
          ? matchPage(snippet, pages, Number(ref.page)) : undefined;
        const dimension = key === 'extendable' ? 'limitations' : key;
        const allowed = quotes.filter(q => q.dimension === dimension);
        const quote = isRecord(ref) ? allowed.find(q => q.page === Number(ref.page) && q.page === page && normalizeEvidenceText(q.snippet).includes(normalizeEvidenceText(snippet))) : undefined;
        if (result?.ok && page && quote && reported(value)) {
          const evidenceId = linkQuote(evidences, id, page, snippet, '文献对比 · ' + key, result.mode);
          fields[field] = value;
          refs[field] = { source: 'LLM', paperId: id, page, snippet, evidenceId, ...metadata };
        } else if (result?.ok && value === MISSING) {
          fields[field] = MISSING;
          refs[field] = { source: 'LLM', paperId: id, ...metadata };
        } else {
          const best = allowed[0];
          fields[field] = MISSING;
          refs[field] = { source: '本地规则', paperId: id, ...metadata };
          if (!best) continue;
          const evidenceId = linkQuote(evidences, id, best.page, best.snippet, '对比依据 · ' + key, 'local');
          fields[field] = key === 'extendable' ? `待验证建议：复核以下限制在不同条件下是否仍成立：${best.snippet}` : best.snippet;
          refs[field] = { source: '本地规则', paperId: id, page: best.page, snippet: best.snippet, evidenceId, ...metadata };
        }
      }
      values[id] = fields;
      sources[id] = refs;
    }
  }
  const mode = combinedMode(Object.values(sources).flatMap(row => Object.values(row).map(ref => ref.source === 'LLM' ? 'llm' : 'local')));
  return { values, sources, evidences, mode, note: '逐格标注来源；引文仅核对原文页内位置，概括与引文的语义对应关系尚未核验。不同数据集或评价指标不可直接排名。' };
}

export function applyComparison(project: Project, result: Awaited<ReturnType<typeof generateComparison>>) {
  const comparisons = { ...project.comparisons };
  const comparisonSources = { ...project.comparisonSources };
  for (const id of Object.keys(result.values)) {
    const values = { ...result.values[id] };
    const row = { ...result.sources[id] };
    for (const key of Object.values(comparisonKeys)) {
      const previous = comparisonSources[id]?.[key];
      const source = typeof previous === 'string' ? previous : previous?.source;
      const old = comparisons[id]?.[key];
      if (source === '人工修订' || (!source && old && old !== MISSING)) {
        values[key] = old || MISSING;
        const previousObject: Partial<ComparisonCellSource> = typeof previous === 'object' && previous !== null ? previous : {};
        row[key] = { ...previousObject, source: '人工修订', paperId: previousObject.paperId ?? id };
      }
    }
    comparisons[id] = values;
    comparisonSources[id] = row;
  }
  const mergedEvidences = new Map<string, Evidence>();
  for (const item of result.evidences) mergedEvidences.set(item.id, item);
  for (const item of project.evidences) mergedEvidences.set(item.id, item);
  return { ...project, comparisons, comparisonSources, evidences: [...mergedEvidences.values()] };
}

// Regenerating replaces earlier generated cards for the same papers; reviewed, manual and unrelated cards stay.
export function applyGaps(project: Project, cards: GapCandidate[], mode: ResearchMode, selectedIds: string[]): Project {
  const kept = project.gaps.filter(g => g.status === 'reviewed' || !g.generatedSource || g.generatedSource === '人工修订'
    || !g.paperIds?.length || !g.paperIds.every(id => selectedIds.includes(id)));
  return { ...project, gaps: [...kept, ...cards], lastGenerationMode: mode };
}

export const BOUNDARY_PHRASE = '在本次检索范围内尚未充分覆盖';
const disallowed = /尚无研究|首次提出|全球首创|从未有人|首次发现|填补国内外空白|世界首创|无人研究|从未研究|no (?:prior )?research|world['’]s first/gi;
const clean = (value: unknown) => usableText(value).replace(disallowed, '证据范围待核实');
const absoluteGapClaims = /尚无研究|尚无文献|目前无研究|目前没有研究|未有研究|缺乏任何研究|不存在相关研究|不存在任何研究|没有相关研究|无任何研究|没有任何研究|此前没有(?:研究|工作|文献)|首次(?:提出|发现|证明|实现)|第一个(?:研究|提出)|首个(?:研究|提出)|最早(?:提出|发现)|全球首创|世界首创|从未有人|从未研究|从未被研究|填补(?:国内外)?空白|填补研究空白|无人研究|无人涉及|完全(?:解决|消除)|彻底(?:解决|消除)|唯一(?:研究|方法|工作)|前所未有|no (?:prior )?research|no studies|no one has|never (?:been studied|studied)|world['’]s first|the first (?:study|work|to)|only (?:study|work)|unprecedented/gi;
const cleanGap = (value: unknown) => usableText(value).replace(absoluteGapClaims, '证据范围待核实');
const bounded = (value: string) => BOUNDARY_PHRASE + '：' + cleanGap(value).replace(/^在本次检索范围内尚未充分覆盖[，。：:、\s]*/, '');

function verifiedEvidence(papers: Paper[], reviews: Reviews, saved: Evidence[]) {
  const index = new Map(saved.flatMap(item => isRecord(item) && typeof item.id === 'string' && item.status === 'fulltext'
    ? [[item.id, item as unknown as Evidence] as const] : []));
  const dimensions = new Set<ReviewEvidence['dimension']>(['research_question', 'method', 'data', 'conclusion', 'innovation', 'limitations']);
  return papers.flatMap(paper => {
    const review = reviews?.[paper.id];
    const citations = Array.isArray(review?.evidence) ? review.evidence : [];
    return citations.flatMap(q => {
      if (!isRecord(q) || typeof q.evidenceId !== 'string' || typeof q.paperId !== 'string' ||
          typeof q.snippet !== 'string' || !Number.isInteger(q.page) || Number(q.page) <= 0 ||
          !dimensions.has(q.dimension as ReviewEvidence['dimension'])) return [];
      const item = index.get(q.evidenceId);
      if (!item || q.paperId !== paper.id || item.paperId !== paper.id ||
          typeof item.excerpt !== 'string' || !Number.isInteger(item.page) || item.page !== q.page ||
          !normalizeEvidenceText(q.snippet) || normalizeEvidenceText(item.excerpt) !== normalizeEvidenceText(q.snippet)) return [];
      return [{ id: item.id, paper_id: paper.id, page: Number(q.page), dimension: q.dimension as ReviewEvidence['dimension'],
        snippet: q.snippet, summary: review && typeof review[q.dimension as ReviewEvidence['dimension']] === 'string'
          ? review[q.dimension as ReviewEvidence['dimension']] : MISSING }];
    });
  });
}

type Verified = ReturnType<typeof verifiedEvidence>[number];
function evidenceReferences(row: Record<string, unknown>, allowed: Map<string, string>, minimumPapers = 1) {
  if (!Array.isArray(row.paper_ids) || !Array.isArray(row.evidence_ids) ||
      !row.paper_ids.every((id): id is string => typeof id === 'string') ||
      !row.evidence_ids.every((id): id is string => typeof id === 'string')) return undefined;
  const paperIds = row.paper_ids as string[];
  const evidenceIds = row.evidence_ids as string[];
  if (paperIds.length < minimumPapers || !evidenceIds.length || new Set(paperIds).size !== paperIds.length ||
      new Set(evidenceIds).size !== evidenceIds.length || evidenceIds.some(id => !allowed.has(id))) return undefined;
  const owners = new Set(evidenceIds.map(id => allowed.get(id)!));
  if (owners.size !== paperIds.length || paperIds.some(id => !owners.has(id))) return undefined;
  return { paperIds: [...paperIds], evidenceIds: [...evidenceIds] };
}

function localGapCards(papers: Paper[], limitations: Verified[], generatedAt: string, inputSnapshot: AnalysisInputSnapshot): GapCandidate[] {
  const paperIds = [...new Set(limitations.map(item => item.paper_id))];
  const cards: GapCandidate[] = [];
  if (limitations.length) {
    const excerpts = limitations.slice(0, 6).map(item => `论文 ${item.paper_id}（第 ${item.page} 页）：${cleanGap(item.snippet).slice(0, 160)}`);
    const extraCount = Math.max(0, limitations.length - excerpts.length);
    const summary = excerpts.join('；') + (extraCount ? `；另有 ${extraCount} 条局限原文线索` : '');
    cards.push({ id: createId('gap'), statement: bounded(`原文线索（待逐条核实）：以下论文记录了局限描述，需核对其适用条件与跨研究范围。${summary}`),
      importance: '厘清各项限制的适用范围，避免将单篇论文的描述推广为领域结论。',
      feasibility: '逐篇回到原文核对页码、实验条件及作者表述，再确定后续补检范围。',
      risks: '这些描述可能依赖特定数据、评价口径或实验条件，不能直接视为共同研究缺口。',
      counterEvidence: '补查采用不同数据或实验条件、并报告相反结果的研究。',
      nextStep: '按证据编号逐条记录限制条件，并检索可能否定该线索的后续研究。',
      paperIds, evidenceIds: [...new Set(limitations.map(item => item.id))], generatedSource: '本地规则', status: 'draft',
      generatedAt, inputSnapshot, kind: 'candidate' });
  }
  const topics = ['局限描述与相邻研究的反例补检', '数据、评价指标和复现条件的并列核对'];
  for (const topic of topics) cards.push({ id: createId('gap'), statement: bounded(`补检任务：${topic}。这是待完成的核查步骤，不是学术结论。`),
    importance: '避免把检索或文本提取遗漏误判为研究缺口。', feasibility: '先人工复查已选全文，再决定是否需要增加数据库或实验。',
    risks: '所选论文数量、原文覆盖或可用条件可能不足。', counterEvidence: '同一问题可能已有相反结论，尚需核实。',
    nextStep: `执行${topic}并记录检索式、证据编号和页码。`, paperIds: papers.map(p => p.id), evidenceIds: [],
    generatedSource: '本地规则', status: 'draft', generatedAt, inputSnapshot, kind: 'check' });
  return cards.slice(0, 3);
}

export async function generateResearchGaps(papers: Paper[], reviews: Reviews, evidences: Evidence[], signal?: AbortSignal, forceLocal = false) {
  signal?.throwIfAborted();
  if (!papers.length) throw new Error('请先选择论文。');
  const limitations = [...new Map(verifiedEvidence(papers, reviews, evidences)
    .filter(item => item.dimension === 'limitations' && Number.isInteger(item.page) && item.page > 0 && !!normalizeEvidenceText(item.snippet))
    .map(item => [item.id, item] as const)).values()];
  const generatedAt = new Date().toISOString();
  const localEvidence = evidences.filter((item): item is Evidence => isRecord(item) && typeof item.id === 'string' && limitations.some(q => q.id === item.id));
  const localSnapshot = createAnalysisSnapshot(papers, localEvidence, papers.map(paper => paper.id));
  const local = () => ({ cards: localGapCards(papers, limitations, generatedAt, localSnapshot), mode: 'local' as const,
    note: `本地规则仅整理原文线索与补检任务，未核验语义；局限证据覆盖 ${new Set(limitations.map(item => item.paper_id)).size}/${papers.length} 篇论文，共 ${limitations.length} 条。` });
  if (forceLocal || !limitations.length) return local();
  const input = papers.map(p => ({ paper_id: p.id, title: p.title, limitations: limitations.filter(item => item.paper_id === p.id).slice(0, 3) })).filter(p => p.limitations.length);
  const inputEvidenceIds = new Set(input.flatMap(item => item.limitations.map(q => q.id)));
  const inputPaperIds = new Set(input.map(item => item.paper_id));
  const inputEvidence = evidences.filter((item): item is Evidence => isRecord(item) && typeof item.id === 'string' && inputEvidenceIds.has(item.id));
  const inputPapers = papers.filter(p => inputPaperIds.has(p.id));
  const inputSnapshot = createAnalysisSnapshot(inputPapers, inputEvidence, papers.map(paper => paper.id));
  const response = await requestJson(`仅据所选论文的 limitations 提出 2–3 个有区分度的候选研究问题。所有缺口只准写“${BOUNDARY_PHRASE}：具体问题”，禁止绝对化断言。不得把不同领域的方法直接排名。输出 {"gaps":[{"gap":"...","importance":"理论或应用价值","feasibility":"数据、方法、时间可行性","risk":"证据和重复研究风险","counter_evidence":"可能反驳该假设的证据及检索方式，不编造已存在的成果","next_step":"可执行验证步骤","paper_ids":["严格复制原有 paper_id"],"evidence_ids":["严格复制本次输入 limitations 中的 id"]}]}。每张卡所有字段必填，paper_ids 必须与 evidence_ids 实际归属的论文集合完全一致；不得省略或增加引用。`, { papers: input }, signal);
  if (!response.ok) return local();
  const rows = isRecord(response.value) ? response.value.gaps : undefined;
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 3) return local();
  const allowed = new Map(input.flatMap(p => p.limitations.map(item => [item.id, p.paper_id] as const)));
  const cards: GapCandidate[] = [];
  for (const row of rows) {
    if (!isRecord(row)) return local();
    const references = evidenceReferences(row, allowed);
    if (!references) return local();
    const content = [row.gap, row.importance, row.feasibility, row.risk, row.counter_evidence, row.next_step].map(cleanGap);
    if (!content.every(reported)) return local();
    const [gap, importance, feasibility, risks, counterEvidence, nextStep] = content;
    const statement = bounded(gap);
    if (cards.some(card => card.statement === statement)) return local();
    cards.push({ id: createId('gap'), statement, importance, feasibility, risks, counterEvidence, nextStep,
      ...references, generatedSource: 'LLM', status: 'draft', generatedAt, inputSnapshot, kind: 'candidate' });
  }
  return cards.length >= 2 ? { cards, mode: response.mode, note: '候选仅限本次发送的原文证据；语义对应关系尚待人工复核，并需进一步补检。' } : local();
}

export async function generateCrossPaperSynthesis(papers: Paper[], reviews: Reviews, evidences: Evidence[], signal?: AbortSignal, forceLocal = false): Promise<ComparisonSynthesis> {
  signal?.throwIfAborted();
  const verified = verifiedEvidence(papers, reviews, evidences).filter(item =>
    Number.isInteger(item.page) && item.page > 0 && !!normalizeEvidenceText(item.snippet));
  const evidenceByPaper = new Map<string, Verified[]>();
  for (const item of verified) {
    const rows = evidenceByPaper.get(item.paper_id) ?? [];
    if (rows.length < 3 && !rows.some(row => row.id === item.id)) rows.push(item);
    evidenceByPaper.set(item.paper_id, rows);
  }
  const eligible = [...new Map(papers.filter(p => p.fullTextStatus === 'fulltext' &&
    (evidenceByPaper.get(p.id)?.length ?? 0) > 0).map(p => [p.id, p])).values()].slice(0, 8);
  const inputEvidence = eligible.flatMap(p => evidenceByPaper.get(p.id) ?? []).map(item => ({
    ...item, snippet: item.snippet.slice(0, 1000), summary: usableText(item.summary).slice(0, 1000),
  }));
  const usedIds = new Set(inputEvidence.map(item => item.id));
  const snapshotPapers = eligible;
  const snapshotEvidence = evidences.filter((item): item is Evidence => isRecord(item) && typeof item.id === 'string' && usedIds.has(item.id));
  const inputSnapshot = createAnalysisSnapshot(snapshotPapers, snapshotEvidence, papers.map(paper => paper.id));
  const generatedAt = new Date().toISOString();
  const local = (): ComparisonSynthesis => ({
    items: [{ id: createId('cross'), kind: 'check',
      statement: '将本次可定位的论文证据逐篇并列核对，记录相同点、差异、冲突及适用条件。',
      conditions: eligible.length >= 2 ? '本地规则不生成跨论文共识；仅提供实际输入的原文位置供人工核对。' : '当前不足两篇论文具备可定位证据，需补充至少两篇论文的原文证据后再比较。',
      paperIds: [...new Set(inputEvidence.map(item => item.paper_id))], evidenceIds: inputEvidence.map(item => item.id) }],
    mode: 'local', generatedAt, inputSnapshot,
    note: `本地并列核对材料，未生成共识；纳入 ${eligible.length} 篇论文、${inputEvidence.length} 条可定位证据${eligible.length === 8 ? '，最多纳入 8 篇' : ''}。`,
  });
  if (forceLocal || eligible.length < 2) return local();
  const input = { papers: eligible.map(p => ({ paper_id: p.id, title: p.title.slice(0, 300) })), evidence: inputEvidence.map(item => ({
    id: item.id, paper_id: item.paper_id, page: item.page, dimension: item.dimension, snippet: item.snippet, summary: item.summary,
  })) };
  const response = await requestJson(`仅使用输入中的论文和 evidence，整理可供研究者核对的跨论文线索，不得推断未给出的信息或编造共识。输出 {"items":[{"kind":"commonality|difference|conflict|comparability","statement":"可核对的简短表述","conditions":"证据适用条件、限制或待核对点","paper_ids":["支持该条目的输入论文原始 ID"],"evidence_ids":["实际发送的 evidence id"]}]}。每项必须至少涉及两篇论文，paper_ids 必须与 evidence_ids 的实际归属集合完全一致；只可引用实际发送的 ID。commonality 仅在多篇输入证据明确支持相同表述时使用，不能把缺失信息当作共识。不同、冲突和可比性线索也须由引文内容或其明确条件支持。`, input, signal);
  if (!response.ok) return local();
  const rows = isRecord(response.value) ? response.value.items : undefined;
  if (!Array.isArray(rows) || !rows.length || rows.length > 12) return local();
  const allowed = new Map(inputEvidence.map(item => [item.id, item.paper_id] as const));
  const findings: CrossPaperFinding[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.kind !== 'string' || !['commonality', 'difference', 'conflict', 'comparability'].includes(row.kind) ||
        typeof row.statement !== 'string' || typeof row.conditions !== 'string') return local();
    const references = evidenceReferences(row, allowed, 2);
    if (!references) return local();
    const statement = cleanGap(row.statement);
    const conditions = cleanGap(row.conditions);
    if (!reported(statement) || !reported(conditions)) return local();
    findings.push({ id: createId('cross'), kind: row.kind as CrossPaperFinding['kind'], statement, conditions, ...references });
  }
  return { items: findings, mode: response.mode, note: '线索仅对应可定位的输入引文，语义对应关系尚待人工复核；未进行额外语义自检。', generatedAt, inputSnapshot };
}

export { PLAN_CLAIM, isResultSection };
const sections: Array<[string, string, string, ReviewEvidence['dimension']?]> = [
  ['引言', '说明选题的应用背景与问题来源。', '哪些问题促使研究者提出这一任务？', 'research_question'],
  ['问题界定', '明确对象、条件和不讨论的范围。', '什么条件下的结论才适用？', 'research_question'],
  ['文献综述：方法脉络', '按共同方法和差异组织文献。', '不同技术路线分别解决了什么？', 'method'],
  ['文献综述：数据与基准', '梳理数据来源和指标口径。', '哪些评测具备可比性？', 'data'],
  ['文献综述：主要发现', '区分已有论文的发现与拟研究内容。', '已有结果能支持哪些有限结论？', 'conclusion'],
  ['局限与候选缺口', '列出限制、反例和补检范围。', '有哪些可能推翻研究假设的反例？', 'limitations'],
  ['目标与预期贡献', '将研究目标与前人工作作区分。', '预期贡献如何验证？', 'innovation'],
  ['研究方法与技术路线', '规划步骤与对照组。', '如何隔离可能的混杂因素？', 'method'],
  ['数据与可行性', '核对数据许可、成本和时间。', '所需数据和资源能否获得？', 'data'],
  ['实验与结果分析计划', '预先确定指标与记录方式。', '哪些结果会否定预期假设？'],
  ['讨论与适用边界', '说明外推限制和替代解释。', '哪些因素可能改变观察到的现象？', 'limitations'],
  ['结论与后续工作', '规划如何回应核心问题。', '还需要哪些独立验证？'],
];

export async function generateResearchOutline(papers: Paper[], reviews: Reviews, evidences: Evidence[], focus: string, signal?: AbortSignal, forceLocal = false, gaps: GapCandidate[] = []) {
  const quotes = verifiedEvidence(papers, reviews, evidences);
  const candidates = gaps.filter(g => g.paperIds?.length && g.paperIds.every(id => papers.some(p => p.id === id))).slice(-3);
  const local = () => {
    const nodes: OutlineNode[] = sections.map(([section, purpose, coreQuestion, dimension]) => {
      const items = quotes.filter(q => q.dimension === dimension);
      const clue = items[0];
      return { id: createId('outline'), section, purpose, coreQuestion: section === '引言' && focus ? `${focus}：${coreQuestion}` : coreQuestion,
        claim: isResultSection(section) ? PLAN_CLAIM : section === '局限与候选缺口' && candidates.length ? candidates[0].statement : clue ? `文献线索（待核对）：${clue.snippet}` : '待研究者确认研究范围与论证依据。',
        evidenceIds: [...new Set(items.map(item => item.id))].slice(0, 6), generatedSource: '本地规则',
        status: items.length ? 'planned' : 'needs-evidence', todo: `围绕“${coreQuestion}”补充依据并核对适用条件。` };
    });
    return { nodes, mode: 'local' as const, note: '已按主题与现有证据生成开题结构。' };
  };
  if (forceLocal || !quotes.length) return local();
  const result = await requestJson(`生成中文开题大纲，按研究主题组织文献，含背景、范围、综述、候选缺口、方法、实验与结果计划、讨论、结论。输出 10–14 个节点的 JSON 数组，每项格式 {"title":"标题","purpose":"章节目的","core_question":"问题","claim":"拟论点","evidence_ids":["原样复制 evidence 的 id，绝不能用 paper_id 或自编编号"],"status":"planned 或 needs-evidence","todo":"具体待办"}。至少一节标题包含“实验”或“结果”，这类章节 claim 必须严格等于“${PLAN_CLAIM}”。不得声称拟开展的研究已经完成；综述章节必须引用输入的证据 ID。`,
    { focus, papers: papers.map(({ id, title }) => ({ id, title })), evidence: quotes, gaps: candidates.map(g => ({ gap: g.statement, risk: g.risks, next_step: g.nextStep })) }, signal);
  if (!result.ok) return local();
  const rows = isRecord(result.value) ? result.value.nodes ?? result.value.outline : result.value;
  if (!Array.isArray(rows)) return local();
  const allowed = new Set(quotes.map(q => q.id));
  const nodes = rows.slice(0, 30).flatMap((item): OutlineNode[] => {
    if (!isRecord(item)) return [];
    const section = clean(item.title);
    if (!section) return [];
    const ids = Array.isArray(item.evidence_ids) ? item.evidence_ids.filter((id): id is string => typeof id === 'string' && allowed.has(id)) : [];
    const isResults = isResultSection(section);
    return [{ id: createId('outline'), section, purpose: clean(item.purpose) || MISSING, coreQuestion: clean(item.core_question) || MISSING,
      claim: isResults ? PLAN_CLAIM : clean(item.claim) || '待补证', todo: clean(item.todo) || '复核来源与研究条件。',
      evidenceIds: [...new Set(ids)], generatedSource: 'LLM', status: isResults || !ids.length || item.status !== 'planned' ? 'needs-evidence' : 'planned' }];
  });
  if (nodes.length < 10 || !nodes.some(n => isResultSection(n.section)) || !nodes.some(n => n.evidenceIds.length)) return local();
  return { nodes, mode: result.mode, note: '已校验开题大纲的证据编号与实验状态。' };
}
