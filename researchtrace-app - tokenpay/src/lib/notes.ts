import type { Project } from '../types';

export function appendPaperNote(project: Project, paperId: string, page: number, excerpt: string): Project {
  const paper = project.papers.find(item => item.id === paperId);
  if (!paper) throw new Error('当前课题中找不到这篇论文。');
  if (!Number.isInteger(page) || page < 1 || paper.pageCount !== undefined && page > paper.pageCount) throw new Error('笔记页码无效。');
  const clean = excerpt.trim().slice(0, 1000);
  if (!clean) throw new Error('请先选择或填写笔记内容。');
  const block = `【${paper.title} · PDF 第 ${page} 页】\n${clean}`;
  if (paper.notes.includes(block)) return project;
  const notes = paper.notes ? `${paper.notes}\n\n${block}` : block;
  return { ...project, papers: project.papers.map(item => item.id === paperId ? { ...item, notes } : item) };
}
