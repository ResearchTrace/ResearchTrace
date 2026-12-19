import type { Paper, Project } from '../types';
import { PLAN_CLAIM, isResultSection } from '../types';
import { isVerifiedPaper } from './metadata';
import { COMPARISON_DIMENSIONS, comparisonEvidence, comparisonSource, isAnalysisSnapshotStale, isLocatedEvidence } from './analysis-state';

function downloadFile(name: string, contents: string, type: string): void {
  const blob = new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value: string | number | undefined): string {
  const raw = String(value ?? '');
  const text = /^[\s]*[=+@-]/.test(raw) ? "'" + raw : raw;
  return `"${text.replace(/"/g, '""')}"`;
}

export function exportPaperCsv(project: Project): void {
  const rows = [
    ['标题', '作者', '年份', '期刊或会议', 'DOI', '引用次数', '引用数据日期', '来源', '元数据状态', '全文状态', '来源链接', '发表日期', '类型', '核验机构', '核验时间', '核验原因', '分区及来源', '收录索引及来源'],
    ...project.papers.map((paper) => [
      paper.title,
      paper.authors.join('; '),
      paper.year ?? '',
      paper.venue ?? '',
      paper.doi ?? '',
      paper.citationCount ?? '',
      paper.citationCountDate ? paper.citationCountDate.slice(0, 10) : '',
      paper.source,
      isVerifiedPaper(paper) ? 'verified' : paper.metadataCheck?.status === 'verified' ? 'needs-review' : paper.metadataCheck?.status ?? 'needs-review',
      paper.fullTextStatus,
      paper.sourceUrl ?? '',
      paper.publicationDate ?? '', paper.workType ?? '', paper.metadataCheck?.provider ?? '', paper.metadataCheck?.checkedAt ?? '',
      paper.metadataCheck?.reasons.join('；') ?? paper.verificationNote ?? '',
      (paper.journalQuartiles ?? []).map(entry => `${entry.system} ${entry.year} ${entry.category} ${entry.quartile}区 ${entry.source} ${entry.version}`).join('；'),
      (paper.journalIndexes ?? []).map(entry => `${entry.index} ${entry.year} ${entry.source} ${entry.version}`).join('；'),
    ]),
  ];
  const csv = `\ufeff${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
  downloadFile(`${safeFilename(project.name)}-文献清单.csv`, csv, 'text/csv;charset=utf-8');
}

export function exportBibtex(papers: Paper[], projectName: string): void {
  const checked = papers.filter(isVerifiedPaper);
  if (!checked.length) return;
  const entries = checked.map((paper, index) => {
    const key = `researchtrace${paper.year ?? 'nd'}${index + 1}`;
    const authors = paper.authors.join(' and ');
    const fields = [
      `  title = {${bibEscape(paper.title)}}`,
      authors ? `  author = {${bibEscape(authors)}}` : '',
      paper.year ? `  year = {${paper.year}}` : '',
      paper.venue ? `  journal = {${bibEscape(paper.venue)}}` : '',
      paper.doi ? `  doi = {${bibEscape(paper.doi)}}` : '',
      paper.sourceUrl ? `  url = {${bibEscape(paper.sourceUrl)}}` : '',
    ].filter(Boolean);
    return `@${paper.venue ? 'article' : 'misc'}{${key},\n${fields.join(',\n')}\n}`;
  });
  downloadFile(`${safeFilename(projectName)}-references.bib`, `${entries.join('\n\n')}\n`, 'application/x-bibtex;charset=utf-8');
}

export function exportOutlineMarkdown(project: Project): void {
  const lines = [`# ${project.name}｜论文大纲`, '', `研究方向：${project.focus || '未填写'}`, ''];
  for (const node of project.outline) {
    lines.push('## ' + node.section, '', '状态：' + ({ planned: '结构已规划', confirmed: '人工确认', 'needs-evidence': '需要补证' })[node.status]);
    lines.push(`来源：${node.generatedSource ?? '本地规则'}`);
    if (node.purpose) lines.push(`\n章节目的：${node.purpose}`);
    if (node.coreQuestion) lines.push(`\n核心问题：${node.coreQuestion}`);
    if (node.claim) lines.push(`\n论点或计划主张：${isResultSection(node.section) ? PLAN_CLAIM : node.claim}`);
    if (node.todo) lines.push(`\n下一步：${node.todo}`);
    const cited = node.evidenceIds
      .map((id) => project.evidences.find((item) => item.id === id))
      .filter((item) => item !== undefined);
    if (cited.length) {
      lines.push('\n证据：');
      for (const item of cited) {
        const paper = project.papers.find((entry) => entry.id === item.paperId);
        lines.push(`- ${paper?.title ?? '未关联论文'}${item.page ? `，第 ${item.page} 页` : ''}：${item.status === 'abstract' ? '[仅摘要] ' : ''}${item.excerpt}`);
      }
    }
    lines.push('');
  }
  downloadFile(`${safeFilename(project.name)}-论文大纲.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
}

export function comparisonCsv(project: Project, selectedIds?: string[]): string {
  const rows = [['论文', '维度', '内容', '生成或编辑来源', '原始来源', '原文定位', '复核状态', '证据编号', '页码', '摘录', '生成时间']];
  for (const paper of project.papers.filter(item => !selectedIds || selectedIds.includes(item.id))) {
    for (const dimension of COMPARISON_DIMENSIONS) {
      const source = comparisonSource(project, paper.id, dimension.key);
      const evidence = comparisonEvidence(project, paper.id, dimension.key);
      const stale = isAnalysisSnapshotStale(source?.inputSnapshot, project.papers, project.evidences);
      rows.push([paper.title, dimension.label, project.comparisons[paper.id]?.[dimension.key] || '未报告', source?.source ?? '来源待核对',
        source?.originSource ?? source?.source ?? '', evidence ? '原文已定位' : '待补证',
        stale ? '输入已变化，需复核' : source?.reviewStatus === 'reviewed' && evidence ? '人工已复核' : '待复核',
        source?.evidenceId ?? '', evidence?.page ? String(evidence.page) : '', evidence?.excerpt ?? source?.snippet ?? '', source?.generatedAt ?? '未记录']);
    }
  }
  return `\ufeff${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}`;
}

export function exportComparisonCsv(project: Project, selectedIds?: string[]): void {
  downloadFile(`${safeFilename(project.name)}-文献对比.csv`, comparisonCsv(project, selectedIds), 'text/csv;charset=utf-8');
}

export function gapsMarkdown(project: Project): string {
  const lines = [`# ${project.name}｜研究缺口候选`, '', '以下内容限于已记录的材料范围，仍需补充检索与人工判断。', ''];
  for (const gap of project.gaps) {
    const stale = isAnalysisSnapshotStale(gap.inputSnapshot, project.papers, project.evidences);
    const located = gap.evidenceIds.length > 0 && gap.evidenceIds.every(id => isLocatedEvidence(project.evidences.find(item => item.id === id), project.papers));
    lines.push(`## ${gap.statement || '待填写的候选问题'}`, '', `来源为 ${gap.generatedSource ?? '来源待核对'}`,
      `复核状态为 ${stale ? '输入已变化，需复核' : gap.status === 'reviewed' && located ? '人工已复核' : '待复核'}`,
      `生成时间为 ${gap.generatedAt ?? '未记录'}`, `内容类型为 ${gap.kind === 'check' ? '补检任务' : '候选问题'}`, '');
    for (const [title, value] of [['研究价值', gap.importance], ['可行性', gap.feasibility], ['风险', gap.risks],
      ['反证与补检建议', gap.counterEvidence], ['下一步', gap.nextStep], ['复核备注', gap.reviewNote]]) {
      lines.push(`### ${title}`, '', value || '待补充', '');
    }
    lines.push('### 输入范围', '', gap.inputSnapshot ? gap.inputSnapshot.paperIds.map(id => project.papers.find(paper => paper.id === id)?.title ?? '论文已移除').join('、') : '历史记录未保存生成输入', '');
    lines.push('### 关联证据', '');
    if (!gap.evidenceIds.length) lines.push('暂无精确证据，作为补检任务保留。');
    for (const id of gap.evidenceIds) {
      const item = project.evidences.find(evidence => evidence.id === id);
      const paper = project.papers.find(entry => entry.id === item?.paperId);
      if (!item) { lines.push(`- ${id} 的证据已失效，需要重新绑定。`); continue; }
      const valid = isLocatedEvidence(item, project.papers);
      lines.push(`- ${paper?.title ?? '论文已移除'} · ${valid ? `第 ${item.page} 页` : '原文待重新核验'} · ${id}`, `  > ${item.excerpt.replace(/\n/g, '\n  > ')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function exportGapsMarkdown(project: Project): void {
  downloadFile(`${safeFilename(project.name)}-研究缺口.md`, gapsMarkdown(project), 'text/markdown;charset=utf-8');
}

function safeFilename(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '-').slice(0, 80) || 'researchtrace';
}

function bibEscape(value: string): string {
  return value.replace(/[{}]/g, '').replace(/\\/g, '');
}
