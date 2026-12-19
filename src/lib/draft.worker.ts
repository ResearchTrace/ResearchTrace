import { createReview } from './draft-review';
import { readPaperDocument } from './research-db';
import type { Project } from '../types';

self.onmessage=async ({data}: MessageEvent<Pick<Project,'papers'|'evidences'|'draftText'>>) => {
  try {
    const review=createReview(data.draftText,data);
    let pages=0, missing=0;
    const papers=data.papers.filter(p=>p.fullTextStatus==='fulltext');
    for(const [index,paper] of papers.entries()) {
      self.postMessage({progress:`正在比对全文 ${index+1}/${papers.length}`});
      const doc=await readPaperDocument(paper.id).catch(()=>undefined);
      if(!doc || (paper.fileHash && doc.fileHash && paper.fileHash!==doc.fileHash) || !doc.pages.some(p=>p.text.trim())) { missing++; continue; }
      for(const page of doc.pages) if(page.text.trim()) {
        review.compare(page.text,`${paper.title} · 第 ${page.page} 页`); pages++;
      }
    }
    self.postMessage({result:review.finish(),pages,missing});
  } catch { self.postMessage({error:'全文比对未完成，请分章节检查或重新加载页面。'}); }
};
