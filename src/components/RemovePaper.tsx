import { useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { Paper } from '../types';

export function RemovePaper({ paper, blocked, onRemove }: { paper: Paper; blocked: boolean; onRemove: () => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  return <>
    <button type="button" className="button button-outline button-small remove-paper" title="从当前课题删除文献" aria-label={`删除文献：${paper.title}`} disabled={blocked} onClick={() => {
      setError(''); ref.current?.showModal(); ref.current?.querySelector('button')?.focus();
    }}><Trash2 size={13}/>删除</button>
    <dialog ref={ref} className="project-editor" aria-label="删除文献" onCancel={event => { if (saving) event.preventDefault(); }}>
      <h2>从当前课题删除文献？</h2>
      <p><strong>{paper.title}</strong></p>
      <p>将移除这篇文献的笔记、精读记录、证据和专属 PDF 缓存，并清除包含它的分析报告、跨文献综合和工作流进度。相关缺口和大纲保留，需重新核对引用。</p>
      <p>不影响其他课题或电脑上的原始文件。此操作无法撤销。</p>
      {error && <p role="alert" className="project-danger">{error}</p>}
      <footer><button type="button" className="button button-outline" disabled={saving} onClick={() => ref.current?.close()}>取消</button>
        <button type="button" className="button project-confirm-delete" disabled={blocked || saving} onClick={async () => {
          setSaving(true); setError('');
          try { await onRemove(); ref.current?.close(); }
          catch (cause) { setError(cause instanceof Error ? cause.message : '删除失败，请重试。'); }
          finally { setSaving(false); }
        }}>{saving ? '删除中…' : '确认删除'}</button></footer>
    </dialog>
  </>;
}
