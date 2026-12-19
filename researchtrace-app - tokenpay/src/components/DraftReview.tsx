import { draftFileText } from '../lib/draft-file';
import { useEffect, useRef, useState } from 'react';
import type { Project } from '../types';
import type { ComplianceIssue } from '../lib/compliance';
import type { reviewWriting, Finding } from '../lib/draft-review';
import './DraftReview.css';

type Props = {project:Project;issues:ComplianceIssue[];checked:boolean;updateDraft:(text:string)=>void};
export function DraftReview({project,issues,checked,updateDraft}:Props) {
  const [view,setView]=useState(0);
  const field=useRef<HTMLTextAreaElement>(null);
  const picker=useRef<HTMLInputElement>(null);
  const [pending,setPending]=useState('');
  const [reading,setReading]=useState(false);
  const [notice,setNotice]=useState('');
  const [progress,setProgress]=useState('');
  const [output,setOutput]=useState<{result:ReturnType<typeof reviewWriting>;pages:number;missing:number}>();
  const report=checked ? output?.result : undefined;
  useEffect(()=>{
    setOutput(undefined); setProgress('');
    if(!checked || !project.draftText.trim()) return;
    if(project.draftText.length>300000) {setProgress('草稿超过 30 万字符，请分章节检查。');return;}
    setProgress('正在准备本地比对…');
    const worker=new Worker(new URL('../lib/draft.worker.ts',import.meta.url),{type:'module'});
    worker.onmessage=({data})=>{
      if(data.progress) {setProgress(data.progress);return;}
      setProgress(data.error||'');
      if(data.result) setOutput(data);
      worker.terminate();
    };
    worker.onerror=()=>{setProgress('本地比对启动失败，请刷新重试。');worker.terminate();};
    worker.postMessage({draftText:project.draftText,papers:project.papers.map(({id,title,abstract,fullTextStatus,fileHash})=>({id,title,abstract,fullTextStatus,fileHash})),evidences:project.evidences});
    return ()=>worker.terminate();
  },[checked,issues,project.draftText,project.papers,project.evidences]);
  function applyFile(append:boolean) {
    const text=append ? [project.draftText,pending].join(String.fromCharCode(10,10)) : pending;
    if(text.length>300000) {setNotice('合并后超过 30 万字符，请拆分后再试。');return;}
    updateDraft(text); setPending(''); setNotice('已导入正文，请核对分段和参考文献后运行检查。');
  }
  function locate(item:Finding) {
    const input=field.current;if(!input)return;
    input.focus();input.setSelectionRange(item.start,item.end);input.scrollIntoView({block:'center'});
  }
  const findings=view===1 ? report?.style : report?.matches;
  const counts=[issues.filter(i=>i.id!=='no-issues' && i.title!=='未发现基础规则提示').length,report?.styleCount,report?.matchCount];
  return <div className="draft-review">
    <section className="draft-editor-panel">
      <input hidden ref={picker} type="file" accept=".docx,.pdf" aria-label="导入论文草稿" onChange={async event=>{
        const file=event.target.files?.[0];event.target.value='';if(!file)return;
        setReading(true);setNotice('正在提取正文…');
        try {const text=await draftFileText(file);setPending(text);setNotice(`${file.name} · 提取 ${text.length.toLocaleString()} 字符，确认后写入草稿。`);}
        catch(e){setNotice(e instanceof Error ? e.message : '文件无法解析。');}
        finally {setReading(false);}
      }}/>
      <div className="dr-import"><button type="button" className="button button-outline" disabled={reading||!!pending} onClick={()=>picker.current?.click()}>导入 Word / PDF</button>
        <span>DOCX ≤ 30 MB · PDF ≤ 60 MB / 500 页 · 仅提取文字</span></div>
      {notice && <p role="status">{notice}</p>}
      {pending && <div className="dr-import"><blockquote>{pending.slice(0,160)}{pending.length>160?'…':''}</blockquote>
        <button className="button button-outline" onClick={()=>{setNotice('');setPending('');}}>取消</button>
        {!!project.draftText && <button className="button button-outline" onClick={()=>applyFile(true)}>追加到末尾</button>}
        <button className="button button-primary" onClick={()=>applyFile(false)}>{project.draftText?'确认替换现有草稿':'使用此正文'}</button></div>}
      <div className="dr-caption"><strong>论文草稿</strong><span>仅在本机检查 · {project.draftText.length.toLocaleString()} 字符</span></div>
      <textarea ref={field} aria-label="待检查草稿" value={project.draftText} onChange={e=>{if(!pending)setNotice('');updateDraft(e.target.value);}} placeholder="粘贴正文与参考文献列表，点击上方「运行本地检查」…" rows={10}/>
    </section>
    <div className="dr-views" role="group" aria-label="检查结果类别">
      {['引用与规范','AIGC 写作特征','本地文本比对'].map((label,i)=><button type="button" key={label} aria-pressed={view===i} onClick={()=>setView(i)}>{label}{report && <span> · {counts[i]} 条</span>}</button>)}
    </div>
    <div className="dr-info" role="status">
      {view===0 && '检查数字引用、参考文献、证据和结论边界。请自行核实引文是否支持原文论点。'}
      {view===1 && '只标记对话残留、模板衔接和空泛评价。人类写作也会出现这些特征，不能判定作者或计算 AI 生成概率。'}
      {view===2 && <>{report && <strong>{report.percent ? `课题材料重合率 ${report.percent} · 比对 ${report.compared} 条材料` : '暂无可比对数据'}<br/></strong>}{report && <span>已读取 {output?.pages} 页本地全文{output?.missing ? `，${output.missing} 篇文件缺失或无文字` : ''}。<br/></span>}比对本课题的本地 PDF 分页文字、摘要和证据摘录，不查询外部数据库。如草稿已收录在课题中，可能与自身重合。正文按行分段，排除参考文献，忽略标点、空白与大小写；连续匹配至少 24 个字母、汉字或数字，重合部分去重后除以正文有效字符数。规范引用也可能匹配，不是抄袭判定。</>}
      {!checked && <div>运行一次本地检查即可查看三类结果。</div>}
      {progress && <div>{progress}</div>}
      {checked && !project.draftText.trim() && <div>请先粘贴待检查内容。</div>}
    </div>
    {view===2 && report && report.matches.length>0 && <Highlights text={project.draftText} matches={report.matches}/>}
    {checked && project.draftText.trim() && (view===0 || report) && <section className="issues-list">
      {view===0 ? issues.map(issue=><article className="issue-card" key={issue.id}><div><strong>{issue.title}</strong><p>{issue.detail}</p>{issue.paperTitle && <p>来源：{issue.paperTitle}{issue.page ? ` · 第 ${issue.page} 页` : ''}</p>}{issue.excerpt&&<blockquote>{issue.excerpt}</blockquote>}</div></article>) : <>
        {view===2 && !report?.compared && <p>请确保正文至少有一段含 24 个有效字符，并在课题中加入含 PDF 全文、摘要或原文摘录的文献。仍可检查文内重复段落。</p>}
        {!findings?.length && (view===1 || report?.compared) ? <p>{view===1 ? '未发现上述写作特征。这不代表文本由人类撰写。' : '在当前可检查范围内未发现字面重合或重复段落。'}</p> : null}
        {findings?.map((item,index)=><article className="issue-card" key={`${view}-${index}`}><div>
          <strong>第 {item.paragraph} 段 · {item.title}</strong><p>{item.detail}</p>
          {item.source && <p>来源：{item.source}</p>}<blockquote>{item.excerpt}</blockquote>
          <button className="button button-outline button-small" type="button" onClick={()=>locate(item)}>{view===2?'定位原文':'定位原段'}</button>
        </div></article>)}
        {(counts[view]??0)>200 && <p>仅展示前 200 条，统计包含全部命中。</p>}
      </>}
    </section>}
  </div>;
}

function Highlights({text,matches}:{text:string;matches:Finding[]}) {
  const ordered=[...matches].sort((a,b)=>a.start-b.start || b.end-a.end);
  const pieces=[];let cursor=0;
  for(const item of ordered) {
    if(item.end<=cursor) continue;
    if(item.start>cursor) pieces.push(text.slice(cursor,item.start));
    pieces.push(<mark key={item.end} title={item.source||item.detail} className={item.source?'dr-match':'dr-repeat'}>{text.slice(Math.max(cursor,item.start),item.end)}</mark>);
    cursor=item.end;
  }
  return <details className="dr-highlights" open><summary>原文高亮 · 黄色为课题材料重合，蓝色为文内重复（最多 200 条）</summary><div>{pieces}{text.slice(cursor)}</div></details>;
}
