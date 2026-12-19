import type { Project } from '../types';
import { REFERENCE_HEADING } from './compliance';

export interface Finding {
  title: string; detail: string; excerpt: string; start: number; end: number;
  paragraph: number; source?: string;
}
const WIDTH = 24;
const clean = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const limit = 200;

export function createReview(draft: string, project: Pick<Project,'papers'|'evidences'>) {
  const heading = REFERENCE_HEADING.exec(draft);
  const body = heading ? draft.slice(0,heading.index) : draft;
  const lines = Array.from(body.matchAll(/[^\r\n]+/g)).filter(m=>m[0].trim()).map((m,index)=>({
    paragraph:index+1, start:m.index!, end:m.index!+m[0].length, text:m[0], normalized:clean(m[0]),
  }));
  const style: Finding[] = [], matches: Finding[] = [];
  let styleCount=0, matchCount=0, covered=0, compared=0;
  const bodyLength=lines.reduce((n,l)=>n+l.normalized.length,0);
  const firstParagraph=new Map<string,number>();
  // Index the draft, not the potentially much larger reference collection.
  const grams = new Map<string,string>();
  for(const {normalized:t} of lines) for(let i=0;i<=t.length-WIDTH;i++) grams.set(t.slice(i,i+WIDTH),'');
  function compare(text:string, source:string) {
    const t=clean(text);
    if(t.length<WIDTH) return;
    compared++;
    for(let i=0;i<=t.length-WIDTH;i++) {
      const key=t.slice(i,i+WIDTH);
      if(grams.get(key)==='') grams.set(key,source);
    }
  }
  function finish() {
  const titles=new Map(project.papers.map(p=>[p.id,p.title]));
  if(grams.size) {
    for(const e of project.evidences) if(titles.has(e.paperId) && (e.status==='fulltext'||e.status==='abstract')) {
      compare(e.excerpt,`${titles.get(e.paperId)} · ${e.page ? `第 ${e.page} 页` : '证据摘录'}`);
    }
    for(const p of project.papers) if(p.abstract) compare(p.abstract,`${p.title} · 摘要`);
  }
  for(const {text,normalized:t,...pos} of lines) {
    const addStyle=(title:string,detail:string)=>{
      styleCount++;
      if(style.length<limit) style.push({...pos,title,detail,excerpt:text.trim().slice(0,220)});
    };
    if(/作为(?:一个|一名)?(?:AI|人工智能|语言模型)|作为大语言模型|as an ai language model|以下是(?:我)?为您(?:生成|撰写|整理)/i.test(text))
      addStyle('可能保留了对话式前言','检查是否把工具回复一同粘贴进正文；若为研究对象的原话，请标明来源。');
    const connectors=text.match(/(?:^|[。！？；;.!?]\s*)\s*(?:首先|其次|再次|最后|此外|与此同时|综上所述|总而言之|值得注意的是|不可否认的是|firstly|secondly|moreover|in conclusion)[，,、\s]/gi);
    if((connectors?.length??0)>=3) addStyle('连续使用模板式衔接','检查各句之间是因果、对比还是并列关系，必要时说明推理依据。');
    const vague=text.match(/具有重要(?:意义|价值)|发挥着?重要作用|具有广阔的应用前景|提供了有力支撑|具有深远影响|奠定了坚实基础|提供了新的思路/g);
    if((vague?.length??0)>=2 && !/\d/.test(text)) addStyle('多处评价缺少具体依据','请核对评价对应的研究对象、适用条件和证据，不要补写未经验证的数据。');
    if(t.length<WIDTH) continue;
    const first=firstParagraph.get(t);
    if(first) {
      matchCount++;
      if(matches.length<limit) matches.push({...pos,title:'正文段落重复',detail:`与正文第 ${first} 段一致（忽略大小写、空白和标点）。不计入课题材料重合率。`,excerpt:text.trim().slice(0,220)});
    } else firstParagraph.set(t,pos.paragraph);
    const offsets:number[]=[];
    for(const match of text.matchAll(/[\p{L}\p{N}]/gu)) {
      for(let k=0;k<match[0].length;k++) offsets.push(match.index!+k);
    }
    let last=0, current='', begin=0, end=0;
    const flush=()=>{
      if(!current) return;
      matchCount++;
      const left=offsets[begin], right=offsets[end-1]+1;
      if(matches.length<limit) matches.push({...pos,start:pos.start+left,end:pos.start+right,title:'与课题材料字面重合',source:current,detail:'请核对原文、引号和引用位置。',excerpt:text.slice(left,Math.min(right,left+220))});
    };
    for(let i=0;i<=t.length-WIDTH;i++) {
      const source=grams.get(t.slice(i,i+WIDTH));
      if(!source) continue;
      covered+=i+WIDTH-Math.max(i,last); last=i+WIDTH;
      if(current!==source||i>end) { flush(); current=source; begin=i; }
      end=i+WIDTH;
    }
    flush();
  }
  return {style,matches,styleCount,matchCount,bodyLength,compared,covered,
    percent:compared && bodyLength ? (100*covered/bodyLength).toFixed(1)+'%' : null};
}
  return {compare,finish};
}
export function reviewWriting(draft:string, project:Pick<Project,'papers'|'evidences'>) {
  return createReview(draft,project).finish();
}
