import { useEffect, useRef } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookMarked,
  BookOpen,
  BookOpenCheck,
  Check,
  Compass,
  FileCheck2,
  FileSearch,
  LoaderCircle,
  Search,
  ShieldCheck,
  Sparkles,
  Table2,
  Upload,
} from 'lucide-react';
import type { NavId, Paper, Project } from '../types';

export interface HomeMessage {id:string; role:'user'|'assistant'; text:string; status?:'working'|'completed'|'failed'|'cancelled'|'needs-input'; source?:'llm'|'local'; target?:NavId; targetLabel?:string}
export interface HomePageProps {project:Project;task:string;setTask:(value:string)=>void;messages:HomeMessage[];busy:boolean;canImport:boolean;llmReady:boolean;onStart:(event:FormEvent)=>void;onStop:()=>void;onNavigate:(page:NavId)=>void;onImport:()=>void;onOpenPaper:(paper:Paper)=>void;onOpenEvidence:()=>void}

const commonEntries: Array<{ page: NavId; title: string; description: string; icon: typeof Compass }> = [
  { page: 'discover', title: '文献搜索', description: '检索并核对真实论文记录', icon: Compass },
  { page: 'library', title: '文献资源库', description: 'PDF 精读、批注与个人笔记', icon: BookOpenCheck },
  { page: 'analysis', title: '文献分析', description: '分析所选论文并生成 Word / JSON 报告', icon: Table2 },
  { page: 'outline', title: '论文大纲', description: '把研究问题组织成写作结构', icon: FileCheck2 },
  { page: 'compliance', title: '规范检查', description: '检查草稿中的引用与表达问题', icon: ShieldCheck },
];

const pageLabels: Partial<Record<NavId, string>> = {
  discover: '文献搜索',
  library: '文献资源库',
  analysis: '文献分析',
  gaps: '文献分析',
  outline: '论文大纲',
  compliance: '规范检查',
  outputs: '成果与导出',
  workbench: '首页',
};

const statusLabels: Record<NonNullable<HomeMessage['status']>, string> = {
  working: '执行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已停止',
  'needs-input': '需要补充信息',
};

function paperFullTextLabel(paper: Paper): string {
  if (paper.fullTextStatus === 'fulltext') return '本地全文';
  if (paper.fullTextStatus === 'abstract-only') return '仅摘要';
  return '仅书目';
}

export function HomePage(props: HomePageProps) {
  const { project, task, setTask, messages, busy, canImport, onStart, onStop, onNavigate, onImport, onOpenPaper, onOpenEvidence } = props;
  const messageContainerRef = useRef<HTMLDivElement>(null);
  const localFullTextCount = project.papers.filter((paper) => paper.fullTextStatus === 'fulltext').length;
  const reviewedCount = project.papers.filter((paper) => Boolean(paper.readingReview)).length;
  const paperById = new Map(project.papers.map((paper): [string, Paper] => [paper.id, paper]));
  const validOriginalEvidenceCount = project.evidences.filter((evidence) =>
    evidence.status === 'fulltext'
    && Number.isInteger(evidence.page)
    && (evidence.page ?? 0) > 0
    && paperById.get(evidence.paperId)?.fullTextStatus === 'fulltext'
  ).length;
  const recentPapers = [...project.papers]
    .sort((left, right) => right.addedAt.localeCompare(left.addedAt))
    .slice(0, 4);

  useEffect(() => {
    const container = messageContainerRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages]);

  return (
    <div className="home-page">
      <section className="home-task-panel home-task-simple" aria-labelledby="home-task-title">
        <div className="home-task-heading">
          <h1 id="home-task-title"><Sparkles size={25} strokeWidth={1.8} aria-hidden="true" />研迹工作台</h1>
          <p>说说你想研究什么，我会帮你检索相关文献</p>
        </div>
        <form className="home-task-form" onSubmit={onStart}>
          <label className="visually-hidden" htmlFor="home-task-input">科研任务描述</label>
          <div className="home-search-field">
            <Search size={18} aria-hidden="true" />
            <input
              id="home-task-input"
              type="text"
              aria-label="科研任务描述"
              value={task}
              onChange={(event) => setTask(event.target.value)}
              placeholder="例如：我想找找有关煤矿安全的课题"
              autoComplete="off"
            />
            {busy && <button className="button button-outline home-stop-button" type="button" aria-label="停止当前任务" onClick={onStop}>停止</button>}
            <button className="button button-primary home-send-button" type="submit" disabled={busy || !task.trim()}>
              {busy ? <LoaderCircle size={14} className="home-spin" aria-hidden="true"/> : <ArrowRight size={15} aria-hidden="true"/>}
              {busy ? '处理中' : '发送'}
            </button>
          </div>
        </form>

        {messages.length > 0 && <details className="home-task-history" open={busy || messages.at(-1)?.status === 'needs-input' || undefined}>
          <summary>{busy ? '正在处理任务' : '查看任务记录'}<span>{messages.filter(message => message.role === 'user').length}</span></summary>
          <div ref={messageContainerRef} className="home-messages home-messages-populated" aria-label="任务对话记录" aria-live="polite">
            <div className="home-message-list">
              {messages.map(message => <article className={`home-message home-message-${message.role}`} key={message.id}>
                <div className="home-message-body">
                  <div className="home-message-meta">
                    <strong>{message.role === 'user' ? '你' : '研迹'}</strong>
                    {message.status && <span className={`home-message-status home-status-${message.status}`}>{statusLabels[message.status]}</span>}
                  </div>
                  <p>{message.text}</p>
                  {message.target && <button className="home-target-link" type="button" onClick={() => onNavigate(message.target!)}>
                    {message.targetLabel || `打开${pageLabels[message.target] ?? '目标页面'}`}<ArrowUpRight size={13}/>
                  </button>}
                </div>
              </article>)}
            </div>
          </div>
        </details>}
      </section>

      <section className="home-shortcuts-section" aria-labelledby="home-shortcuts-title">
        <div className="home-section-heading">
          <div>
            <span className="home-eyebrow">QUICK ACCESS</span>
            <h2 id="home-shortcuts-title">常用入口</h2>
          </div>
          <span>进入后再决定下一步</span>
        </div>
        <div className="home-shortcuts-grid">
          {commonEntries.map(({ page, title, description, icon: Icon }) => (
            <button className="home-shortcut" key={page} type="button" onClick={() => onNavigate(page)}>
              <span className="home-shortcut-icon"><Icon size={17}/></span>
              <span className="home-shortcut-copy"><strong>{title}</strong><small>{description}</small></span>
              <ArrowUpRight className="home-shortcut-arrow" size={14} aria-hidden="true"/>
            </button>
          ))}
        </div>
      </section>

      <section className="home-library-section" aria-labelledby="home-library-title">
        <div className="home-section-heading home-library-heading">
          <div>
            <span className="home-eyebrow">YOUR LIBRARY</span>
            <h2 id="home-library-title">文献资源库</h2>
          </div>
          <div className="home-library-heading-actions">
            <button className="button button-outline button-small" type="button" disabled={!canImport} onClick={onImport}><Upload size={13} aria-hidden="true"/>导入 PDF</button>
            <button className="home-view-library" type="button" onClick={() => onNavigate('library')}>
              查看全部<ArrowUpRight size={14} aria-hidden="true"/>
            </button>
          </div>
        </div>

        <div className="home-library-stats" aria-label="当前课题文献数据">
          <div className="home-library-stat">
            <span className="home-stat-icon"><BookOpen size={15}/></span>
            <span><small>文献总数</small><strong>{project.papers.length}</strong></span>
          </div>
          <div className="home-library-stat">
            <span className="home-stat-icon home-stat-green"><FileSearch size={15}/></span>
            <span><small>本地全文</small><strong>{localFullTextCount}</strong></span>
          </div>
          <div className="home-library-stat">
            <span className="home-stat-icon home-stat-copper"><BookMarked size={15}/></span>
            <span><small>已精读</small><strong>{reviewedCount}</strong></span>
          </div>
          <button className="home-library-stat home-evidence-stat" type="button" onClick={onOpenEvidence} aria-label={`打开证据库，有效原文证据 ${validOriginalEvidenceCount} 条`}>
            <span className="home-stat-icon home-stat-olive"><Check size={15}/></span>
            <span><small>有效原文证据</small><strong>{validOriginalEvidenceCount}</strong></span>
            <ArrowUpRight size={13} className="home-evidence-arrow" aria-hidden="true"/>
          </button>
        </div>

        {recentPapers.length ? (
          <div className="home-recent-papers" aria-label="最近加入的文献">
            {recentPapers.map((paper) => (
              <button className="home-paper-row" type="button" key={paper.id} onClick={() => onOpenPaper(paper)}>
                <span className="home-paper-icon"><FileSearch size={15}/></span>
                <span className="home-paper-copy">
                  <strong title={paper.title}>{paper.title}</strong>
                  <small>
                    {paper.authors.length ? paper.authors.slice(0, 3).join(' · ') : '作者信息待补'}
                    {' · '}{paper.year ?? '年份待核'}
                    {' · '}{paper.source}
                  </small>
                </span>
                <span className={`home-paper-status ${paper.fullTextStatus === 'fulltext' ? 'home-paper-status-fulltext' : ''}`}>
                  {paperFullTextLabel(paper)}
                </span>
                <ArrowUpRight size={13} className="home-paper-arrow" aria-hidden="true"/>
              </button>
            ))}
          </div>
        ) : (
          <div className="home-library-empty">
            <span className="home-empty-icon"><FileSearch size={20}/></span>
            <div className="home-empty-copy">
              <strong>当前课题还没有文献</strong>
              <p>导入本地 PDF，或先检索真实论文加入课题。</p>
            </div>
            <div className="home-empty-actions">
              <button className="button button-primary button-small" type="button" disabled={!canImport} onClick={onImport}>
                <Upload size={13} aria-hidden="true"/>导入 PDF
              </button>
              <button className="button button-outline button-small" type="button" onClick={() => onNavigate('discover')}>
                <Search size={13} aria-hidden="true"/>检索文献
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
