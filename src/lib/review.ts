import type { DocumentPageText } from './research-db';
import type { Evidence, Paper, Project, ReadingReview, ReviewEvidence } from '../types';
import { createId } from '../types';
import { isRecord, requestJson } from './llm';
import { getStoredPdf } from './storage';

export const REVIEW_DIMENSIONS = [
  { key: 'research_question', label: '研究问题' }, { key: 'method', label: '方法' },
  { key: 'data', label: '数据与实验' }, { key: 'conclusion', label: '主要结论' },
  { key: 'innovation', label: '核心创新' }, { key: 'limitations', label: '研究局限' },
] as const;
export type ReviewDimension = ReviewEvidence['dimension'];
type Fields = Pick<ReadingReview, ReviewDimension>;
export const MISSING = '未报告';
export const REVIEW_BUDGET = 16_000;
const keys = REVIEW_DIMENSIONS.map(d => d.key);

export function normalizeEvidenceText(value: string): string {
  return value.toLowerCase().replace(/ﬁ/g, 'fi').replace(/ﬂ/g, 'fl')
    .replace(/[\u2010-\u2015]/g, '-').replace(/-\s+/g, '').replace(/\s+/g, ' ').trim();
}

export function matchPage(snippet: string, pages: DocumentPageText[], claimedPage?: number) {
  const needle = normalizeEvidenceText(snippet);
  if (!needle || snippet.length > 1000) return undefined;
  const matches = (p: DocumentPageText) => normalizeEvidenceText(p.text).includes(needle);
  const claimed = pages.find(p => p.page === claimedPage);
  return claimed && matches(claimed) ? claimed.page : pages.find(matches)?.page;
}

// Preserve the abstract and a window from each remaining page, including late limitations.
export function reviewCorpus(pages: DocumentPageText[], maxTokens = REVIEW_BUDGET) {
  const budget = Math.max(1, Math.floor(maxTokens)) * 3;
  const usable = pages.filter(p => p.text.trim());
  const complete = usable.map(p => `\n[page ${p.page}]\n${p.text}`);
  const size = complete.reduce((total, part) => total + part.length, 0);
  if (size <= budget) return { text: complete.join(''), pages: usable, truncated: false, usedTokens: Math.ceil(size / 3) };
  const usedPages: DocumentPageText[] = [];
  let text = '';
  let truncated = false;
  for (const [i, page] of usable.entries()) {
    const prefix = `\n[page ${page.page}]\n`;
    const remaining = budget - text.length;
    const allowance = Math.max(i === 0 ? Math.min(4800, Math.floor(budget / 3)) : 0,
      Math.floor(remaining / (usable.length - i))) - prefix.length;
    if (allowance < 1) { truncated = true; continue; }
    const part = page.text.slice(0, allowance);
    text += prefix + part;
    usedPages.push({ page: page.page, text: part });
    if (part.length !== page.text.length) truncated = true;
  }
  return { text, pages: usedPages, truncated, usedTokens: Math.ceil(text.length / 3) };
}

const cues: Record<ReviewDimension, RegExp[]> = {
  research_question: [/\bwe (address|study|consider|focus|aim|present|reframe)|our goal|this (paper|article|survey)|本文|研究问题|目标是/i, /\b(task of|problem of|challenging|dominant|existing approaches)\b|现有方法|针对/i],
  method: [/\b(we (use|employ|propose|train|use a single)|our (method|system|model|approach)|our network|based solely on)\b|本文采用|我们采用/i, /\b(architecture|framework|algorithm|approach|network|model)\b|方法|架构|算法/i],
  data: [/\b(dataset[s]?|data set[s]?|training set|test set|benchmark[s]?|training data|corpus|we evaluate)\b|数据集|评价指标/i, /\b(experiments?|baseline|evaluation)\b|实验|评估/i],
  conclusion: [/\b(achieves?|outperforms?|our (results|experiments)|we (find|show|demonstrate)|results (show|indicate)|we conclude)\b|结果表明|研究发现/i, /\b(performs?|improves?|speed|results|performance)\b|结论|实验结果/i],
  innovation: [/\b(we (propose|introduce|present)|our contribution|novel|new (model|approach|network)|this survey)\b|本文提出|创新|新颖|贡献/i, /\b(first|unified|survey|proposed)\b|提出了|新方法/i],
  limitations: [/\b(limitations?|struggles? (with|to)|future work|we plan to|drawback[s]?|disadvantage[s]?|we cannot|still has|major challenges?|fails? to|computationally expensive)\b|局限|未来工作|仍需|限制/i, /\b(challenges?|difficult to|constraints?|remains?|restricted to|unable to|limited by)\b|挑战|尚未/i],
};

function emptyFields(): Fields {
  return { research_question: MISSING, method: MISSING, data: MISSING, conclusion: MISSING, innovation: MISSING, limitations: MISSING };
}

export function buildLocalReview(paper: Paper, pages: DocumentPageText[], maxTokens = REVIEW_BUDGET): ReadingReview {
  const input = reviewCorpus(paper.fullTextStatus === 'fulltext' ? pages : [], maxTokens);
  const values = emptyFields();
  const evidence: ReviewEvidence[] = [];
  const used = new Set<string>();
  const candidates = input.pages.flatMap(page => page.text.split(/(?<=[.!?])\s+|(?<=[。！？])/)
    .map(text => text.trim().replace(/^.*?\bAbstract\s*[—:]?\s*/i, ''))
    .filter(text => text.length >= 22 && text.length <= 550 && !/^\[\d+\]/.test(text))
    .map(snippet => ({ page: page.page, snippet, normalized: normalizeEvidenceText(snippet) })));
  for (const key of keys) {
    const ranked = candidates.map(entry => {
      const index = cues[key].findIndex(rule => rule.test(entry.normalized));
      let score = index === 0 ? 6 : index === 1 ? 2 : -100;
      if (used.has(entry.normalized)) score -= 5;
      if (entry.snippet.length > 330) score -= 3;
      if (/\b(we |our |this (article|paper)|本文)/i.test(entry.snippet)) score += 1;
      if (key === 'conclusion' && /\d+\.\d+|%|BLEU|mAP/i.test(entry.snippet)) score += 2;
      if (key === 'data' && /training|dataset|benchmark|数据集/i.test(entry.snippet)) score += 2;
      if (key === 'limitations' && /struggles|we plan to|still has|局限/i.test(entry.snippet)) score += 3;
      return { ...entry, score };
    }).sort((a, b) => b.score - a.score);
    const best = ranked.find(item => item.score > 0);
    if (!best) continue;
    used.add(best.normalized);
    values[key] = best.snippet;
    evidence.push({ dimension: key, page: best.page, snippet: best.snippet, paperId: paper.id });
  }
  return { ...values, evidence, pendingEvidenceDimensions: keys.filter(k => values[k] !== MISSING && !evidence.some(ev => ev.dimension === k)),
    mode: 'local', truncated: input.truncated, used_tokens: input.usedTokens, updatedAt: new Date().toISOString() };
}

export async function createPaperReview(paper: Paper, pages: DocumentPageText[], maxTokens = REVIEW_BUDGET, signal?: AbortSignal): Promise<ReadingReview> {
  const input = reviewCorpus(pages, maxTokens);
  const local = () => buildLocalReview(paper, pages, maxTokens);
  if (paper.fullTextStatus !== 'fulltext' || !input.text) return local();
  const text = `题名：${paper.title}\n文本截断：${input.truncated}\n${input.text}`;
  const response = await requestJson(`精读这一篇论文。输出一个 JSON 对象，六个字符串字段 ${keys.join(', ')}，以及 evidence 数组。每维概括一句，缺失填「未报告」。研究问题可概括作者所解决的任务，data 可为评测集、综述对象或基准，innovation 可为综述贡献，limitations 可为作者明示的失败、适用限制、权衡或未来工作。不要把综述引用的实验当成作者自己的。每个有内容的维度都必须给出独立证据 {"dimension":"method","page":1,"snippet":"..."}，已填写的维度每个至少一行；dimension 必须是上述英文字段名之一。page 用 [page n] 的 PDF 页序号，snippet 是该页逐字复制的连续原文（建议 40–180 字符，保留原语言、空格、大小写、标点，不改写、不加省略号）。`,
    text, signal);
  if (!response.ok || !isRecord(response.value)) return local();
  const raw = response.value;
  const fields = emptyFields();
  if (!keys.some(k => typeof raw[k] === 'string' && raw[k].trim())) return local();
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === 'string' && value.trim()) fields[key] = value.trim().slice(0, 5000);
  }
  const evidence: ReviewEvidence[] = [];
  const missing = () => keys.filter(k => fields[k] !== MISSING && !evidence.some(item => item.dimension === k));
  // A quote only counts when it is found verbatim on a page of this PDF.
  const collect = (value: unknown, onlyMissing: boolean) => {
    if (!Array.isArray(value)) return;
    for (const row of value.slice(0, 80)) {
      if (!isRecord(row) || typeof row.snippet !== 'string') continue;
      const dimension = keys.find(k => k === row.dimension);
      if (!dimension || fields[dimension] === MISSING || (onlyMissing && evidence.some(item => item.dimension === dimension))) continue;
      const snippet = row.snippet.trim();
      const page = matchPage(snippet, pages, Number(row.page));
      if (!page || evidence.some(item => item.dimension === dimension && item.page === page && item.snippet === snippet)) continue;
      evidence.push({ dimension, paperId: paper.id, page, snippet });
    }
  };
  collect(raw.evidence, false);
  const gaps = missing();
  if (gaps.length) {
    // One bounded follow-up: the paper was summarised, but a dimension was left without a usable quote.
    const retry = await requestJson(`上一轮缺少这些维度的逐字原文证据：${gaps.join(', ')}。对其中每个维度各给一行 {"dimension":"维度名","page":页序号,"snippet":"..."}。snippet 必须是下文同一页内连续复制的原文（40–180 字符，保留大小写、空格和标点，不改写、不加省略号）；page 用 [page n] 的 PDF 页序号。确实找不到的维度省略该行。输出 {"evidence":[...]}。`,
      text, signal);
    if (retry.ok && isRecord(retry.value)) collect(retry.value.evidence, true);
  }
  const pending = missing();
  for (const key of pending) fields[key] = '待补证';
  return { ...fields, evidence, pendingEvidenceDimensions: pending, mode: response.mode,
    truncated: input.truncated, used_tokens: input.usedTokens, updatedAt: new Date().toISOString() };
}

export async function readLocalPdfPages(paperId: string, signal?: AbortSignal): Promise<DocumentPageText[]> {
  signal?.throwIfAborted();
  const stored = await getStoredPdf(paperId);
  if (!stored) throw new Error('找不到本地 PDF，请重新导入原文件。');
  signal?.throwIfAborted();
  if (stored.pages?.length) return stored.pages;
  const { parseLocalPdf } = await import('./pdf');
  return (await parseLocalPdf(new File([stored.blob], stored.fileName, { type: 'application/pdf' }))).pages;
}

// The caller supplies a copy of the evidence list for the current checkpoint.
export function linkQuote(evidence: Evidence[], paperId: string, page: number, snippet: string, label: string, mode: ReadingReview['mode']) {
  const normalized = normalizeEvidenceText(snippet);
  const existing = evidence.find(e => e.paperId === paperId && e.page === page && e.status === 'fulltext' && normalizeEvidenceText(e.excerpt) === normalized);
  if (existing) return existing.id;
  const id = createId('evidence');
  evidence.push({ id, paperId, page, excerpt: snippet, label, mode, status: 'fulltext', createdAt: new Date().toISOString() });
  return id;
}

export function applyReview(project: Project, paper: Paper, review: ReadingReview, pages: DocumentPageText[]): Project {
  const evidences = [...project.evidences];
  const evidence = review.evidence.flatMap(citation => {
    if (citation.paperId !== paper.id) return [];
    const page = matchPage(citation.snippet, pages, citation.page);
    if (!page) return [];
    const label = REVIEW_DIMENSIONS.find(d => d.key === citation.dimension)?.label ?? citation.dimension;
    const evidenceId = linkQuote(evidences, paper.id, page, citation.snippet, `精读 · ${label}`, review.mode);
    return [{ ...citation, page, evidenceId }];
  });
  // Pending means "summarised but not yet backed by a quote"; an unreported dimension is not pending.
  const readingReview = { ...review, evidence, pendingEvidenceDimensions: keys.filter(k => review[k] !== MISSING && !evidence.some(e => e.dimension === k)) };
  return { ...project, evidences, papers: project.papers.map(item => item.id === paper.id ? { ...item, readingReview, readingStatus: 'read' } : item) };
}
