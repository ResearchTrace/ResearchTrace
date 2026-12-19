import type { Evidence, Project } from '../types';

export type IssueSeverity = 'error' | 'warning' | 'note';
export interface ComplianceIssue {
  id: string;
  severity: IssueSeverity;
  title: string;
  detail: string;
  excerpt?: string;
  paperTitle?: string;
  page?: number;
}

const SOURCE_CUES = /研究表明|研究发现|数据显示|结果显示|证明|证实|首次提出|尚无研究|显著提高|显著降低|所有研究|普遍认为|因此可以确定|必然导致/;
export const REFERENCE_HEADING = /^[ \t]*(?:#{1,6}[ \t]*)?(?:参考文献|references)[ \t]*[:：]?[ \t]*(?=$|\[\d+\])/im;
const CITATION = /\[\s*(\d+(?:\s*[-–—,，、]\s*\d+)*)\s*\]/;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function splitSentences(text: string): string[] {
  return text.split(/(?<=[。！？!?；;])\s*/).map((sentence) => sentence.trim()).filter(Boolean);
}

export function analyzeDraft(draft: string, project: Project): ComplianceIssue[] {
  const issues: ComplianceIssue[] = [];
  const content = draft.trim();
  if (!content) {
    return [{ id: 'empty-draft', severity: 'note', title: '先粘贴待检查内容', detail: '检查在当前浏览器本地运行，不会将草稿发送到外部服务。' }];
  }

  const heading = REFERENCE_HEADING.exec(content);
  const body = heading ? content.slice(0, heading.index) : content;
  const referenceSection = heading ? content.slice(heading.index + heading[0].length) : '';
  const bibliography = referenceSection.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const referenceIds = new Set<number>();
  for (const line of bibliography) {
    const match = line.match(/^\[(\d+)\]/);
    if (!match) continue;
    const id = Number(match[1]);
    if (referenceIds.has(id)) {
      issues.push({
        id: `duplicate-${id}-${issues.length}`,
        severity: 'error',
        title: `参考文献编号 [${id}] 重复`,
        detail: '为每条来源分配独立编号，并同步正文。',
        excerpt: line,
      });
    }
    referenceIds.add(id);
  }

  const citationIds = new Set<number>();
  for (const group of body.matchAll(new RegExp(CITATION, 'g'))) {
    const parts = group[1].split(/[,，、]/).map((part) => part.trim()).filter(Boolean);
    for (const part of parts) {
      const range = part.match(/^(\d+)\s*[-–—]\s*(\d+)$/);
      if (range) {
        const start = Number(range[1]);
        const end = Number(range[2]);
        if (end >= start && end - start < 100) {
          for (let number = start; number <= end; number += 1) citationIds.add(number);
          continue;
        }
        issues.push({
          id: `invalid-citation-range-${issues.length}`,
          severity: 'warning',
          title: '引用范围需要复核',
          detail: '请使用递增且合理的连续编号范围。',
          excerpt: group[0],
        });
        continue;
      }
      const value = Number(part);
      if (Number.isSafeInteger(value) && value > 0) citationIds.add(value);
    }
  }

  for (const id of citationIds) {
    if (!referenceIds.has(id)) {
      issues.push({
        id: `missing-reference-${id}`,
        severity: 'error',
        title: `正文引用 [${id}] 未匹配到参考文献`,
        detail: '请核对编号和参考文献列表。该工具仅检查编号对应，不判断文献内容是否真正支持观点。',
      });
    }
  }
  for (const id of referenceIds) {
    if (!citationIds.has(id)) {
      issues.push({
        id: `unused-reference-${id}`,
        severity: 'warning',
        title: `参考文献 [${id}] 未在正文中找到引用`,
        detail: '请确认该条是否应保留，或正文是否缺少对应引用。',
      });
    }
  }

  if (project.papers.length === 0 && citationIds.size > 0) {
    issues.push({
      id: 'no-library-papers',
      severity: 'warning',
      title: '课题库中尚无已保存论文',
      detail: '当前无法将文中编号与项目文献进行核对。请先导入论文或标记为待核验。',
    });
  }

  for (const [index, sentence] of splitSentences(body).entries()) {
    if (SOURCE_CUES.test(sentence) && !CITATION.test(sentence)) {
      issues.push({
        id: `source-needed-${index}`,
        severity: 'warning',
        title: '这句话可能需要来源',
        detail: '检测到事实性或强结论措辞，但句内未找到数字型引用。请核对原始证据并按目标格式补充引用。',
        excerpt: sentence.slice(0, 280),
      });
    }
    if (/首次提出|尚无研究|完全优于|证明了所有|必然导致/.test(sentence)) {
      issues.push({
        id: `overclaim-${index}`,
        severity: 'warning',
        title: '检查结论是否超出证据范围',
        detail: '全局性或绝对化表述通常需要限定检索范围、研究对象和条件；本提示不代表自动判定结论错误。',
        excerpt: sentence.slice(0, 280),
      });
    }
  }

  const evidence = project.evidences.filter((item) => item.excerpt.trim().length >= 30);
  const normalizedBody = normalize(body);
  for (const item of evidence) {
    const candidate = normalize(item.excerpt).slice(0, 100);
    if (candidate.length >= 30 && normalizedBody.includes(candidate)) {
      const paper = project.papers.find((entry) => entry.id === item.paperId);
      issues.push({
        id: `overlap-${item.id}`,
        severity: 'warning',
        title: '草稿与已保存证据有较长字面重合',
        detail: '请对照原文确认是否为规范直接引语，或在准确归属来源的前提下重新组织自己的论述。此提示仅比较当前项目中保存的证据，不是查重结论。',
        excerpt: item.excerpt.slice(0, 240),
        paperTitle: paper?.title,
        page: item.page,
      });
    }
  }

  const entries = bibliography.filter((line) => /^\[\d+\]/.test(line));
  if (entries.length > 0 && bibliography.some((line) => /^\d+[.)、]/.test(line))) {
    issues.push({
      id: 'reference-mixed',
      severity: 'warning',
      title: '参考文献编号格式不统一',
      detail: '检测到方括号与其他编号混用。统一为 [1] 格式后重新检查对应关系。',
    });
  }
  const incompleteReferences = entries.filter((line) => !/(19|20)\d{2}/.test(line));
  if (incompleteReferences.length > 0) {
    issues.push({
      id: 'reference-year-check',
      severity: 'warning',
      title: `${incompleteReferences.length} 条参考文献未识别到年份`,
      detail: '可能是书籍、网页、古籍或格式不完整。请按目标引用规范人工核对，不要自动补造出版信息。',
      excerpt: incompleteReferences.slice(0, 3).join('\n'),
    });
  }

  if (citationIds.size === 0) {
    issues.push({
      id: 'no-numbered-citations',
      severity: 'note',
      title: '没有检测到数字型引用',
      detail: '若使用作者—年份等引用格式，本地规则不会识别该格式；请仍然核对每条观点与来源的对应关系。',
    });
  }

  if (issues.length === 0) {
    issues.push({
      id: 'basic-check-passed',
      severity: 'note',
      title: '未发现基础规则提示',
      detail: '这不代表引用内容已获学术验证，也不等同于查重、同行评审或学术规范认证。',
    });
  }
  return issues;
}

export function evidenceForPaper(evidence: Evidence[], paperId: string): Evidence[] {
  return evidence.filter((item) => item.paperId === paperId);
}

export function countIssues(issues: ComplianceIssue[], severity: IssueSeverity): number {
  return issues.filter((item) => item.severity === severity).length;
}
