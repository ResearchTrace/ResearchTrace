import { createProject, type AppState, type Project } from '../types';

export type ProjectAction = 'create' | 'rename' | 'delete';

export function exclusiveFiles(state: AppState, removed: Project) {
  const retained = new Set(state.projects.flatMap(item => item.papers.map(paper => paper.id)));
  return removed.papers.map(paper => paper.id).filter(id => !retained.has(id));
}

export function changeProject(current: AppState, action: ProjectAction, raw: string, id: string): AppState {
  const selected = current.projects.find(item => item.id === id);
  if (!selected || id !== current.activeProjectId) throw new Error('当前课题已切换。');
  const name = raw.trim();
  if (!name && action !== 'delete') throw new Error('请输入课题名称。');
  if (action !== 'delete' && current.projects.some(item => (action === 'create' || item.id !== id) && item.name.trim() === name)) throw new Error('已有同名课题，请换一个名称。');
  let projects = current.projects;
  let activeProjectId = id;
  if (action === 'create') {
    const next = createProject(name);
    projects = [...projects, next]; activeProjectId = next.id;
  } else if (action === 'rename') {
    projects = projects.map(item => item.id === id ? { ...item, name, updatedAt: new Date().toISOString() } : item);
  } else {
    const index = projects.indexOf(selected);
    projects = projects.filter(item => item.id !== id);
    if (!projects.length) projects = [createProject('未命名课题')];
    activeProjectId = projects[Math.min(index, projects.length - 1)].id;
  }
  return { ...current, projects, activeProjectId };
}
