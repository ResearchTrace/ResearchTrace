import { useEffect, useRef, useState } from 'react';
import { Ellipsis, Plus, Trash2, X } from 'lucide-react';
import type { Project } from '../types';
import './ProjectActions.css';

import type { ProjectAction } from '../lib/project-actions';
interface Props {
  project: Project;
  last: boolean;
  disabled: boolean;
  onCommit: (action: ProjectAction, name: string, id: string) => Promise<void>;
}

export function ProjectActions({ project, last, disabled, onCommit }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [action, setAction] = useState<ProjectAction>();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const removing = action === 'delete';
  function open(next: ProjectAction) {
    setName(next === 'create' ? '' : project.name);
    setError(''); setAction(next);
  }
  useEffect(() => {
    if (!action) return;
    dialog.current?.showModal();
    if (action === 'delete') dialog.current?.querySelector<HTMLButtonElement>('.project-cancel')?.focus();
    else { field.current?.focus(); field.current?.select(); }
  }, [action]);
  return <div className="project-caption">
    <span className="sidebar-caption">当前课题</span>
    <button type="button" title="新建课题" aria-label="新建课题" disabled={disabled} onClick={() => open('create')}><Plus size={16}/></button>
    <button type="button" title="重命名或删除课题" aria-label="管理当前课题" disabled={disabled} onClick={() => open('rename')}><Ellipsis size={16}/></button>
    {action && <dialog className="project-editor" ref={dialog} aria-labelledby="project-editor-title" onCancel={e => { e.preventDefault(); if (!saving) setAction(undefined); }}>
      <form onSubmit={async e => {
        e.preventDefault();
        if (saving || disabled) return;
        if (!removing && !name.trim()) { setError('请输入课题名称。'); return; }
        setSaving(true);
        try { await onCommit(action, name.trim(), project.id); setAction(undefined); }
        catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败，请重试。'); }
        finally { setSaving(false); }
      }}>
        <header><h2 id="project-editor-title">{removing ? '删除课题？' : action === 'create' ? '新建课题' : '管理当前课题'}</h2>
          <button type="button" aria-label="关闭" disabled={saving} onClick={() => setAction(undefined)}><X size={17}/></button></header>
        {removing ? <p>将永久删除「{project.name}」及其 {project.papers.length} 篇文献、专属 PDF、笔记、分析和大纲。此操作无法撤销。{last && '这是最后一个课题，删除后将创建空白课题。'}</p> :
          <label>课题名称<input ref={field} value={name} disabled={saving} placeholder="请输入课题名称" onChange={e => { setName(e.target.value); setError(''); }}/></label>}
        {error && <p className="project-danger" role="alert">{error}</p>}
        <footer>
          {action === 'rename' && <button type="button" className="project-danger" disabled={saving} onClick={() => open('delete')}><Trash2 size={14}/>删除课题</button>}
          <button type="button" className="button button-outline project-cancel" disabled={saving} onClick={() => setAction(undefined)}>取消</button>
          <button type="submit" className={`button ${removing ? 'project-confirm-delete' : 'button-primary'}`} disabled={saving || disabled || (action === 'rename' && name.trim() === project.name)}>{saving ? '保存中…' : removing ? '确认删除' : action === 'create' ? '创建课题' : '重命名'}</button>
        </footer>
      </form>
    </dialog>}
  </div>;
}
