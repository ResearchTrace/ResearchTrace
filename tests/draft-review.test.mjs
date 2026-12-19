import { withModules } from './harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
await withModules(async ({load,types})=>{
  const {reviewWriting}=await load('lib/draft-review');
  const {analyzeDraft}=await load('lib/compliance');
  const p=types.createProject('test');
  const text='abcdefghijklmnopqrstuvwxyz';
  p.papers=[{id:'p',title:'Test Paper',abstract:text}];
  p.evidences=[{id:'e',paperId:'p',page:3,excerpt:text,status:'fulltext'}];
  await test('overlap counts each character once and reports the evidence page',()=>{
    const r=reviewWriting(text.toUpperCase()+'\n'+'1'.repeat(26)+'\n参考文献\n[1] '+text,p);
    assert.equal(r.percent,'50.0%');assert.equal(r.covered,26);assert.equal(r.matchCount,1);assert.match(r.matches[0].source,/Test Paper · 第 3 页/);
  });
  await test('internal duplicates do not imply a database match',()=>{
    const r=reviewWriting(text+'\n'+text,types.createProject('empty'));assert.equal(r.percent,null);assert.equal(r.matchCount,1);assert.equal(r.matches[0].paragraph,2);
  });
  await test('style clues point to source lines and exclude bibliography',()=>{
    const line='首先，明确对象。其次，对照样本。最后，总结。';const draft='导论\n'+line+'\nReferences\n作为AI语言模型';
    const r=reviewWriting(draft,p);assert.equal(r.styleCount,1);assert.equal(draft.slice(r.style[0].start,r.style[0].end),line);
    assert.equal(reviewWriting('作为一个AI语言模型，我不能推断作者。',p).styleCount,1);
    assert.equal(reviewWriting('本次调查共有 73 人参加。',p).styleCount,0);
  });
  await test('short passages and generated notes are not reference material',()=>{
    assert.equal(reviewWriting(text.slice(0,23),p).percent,null);
    assert.equal(reviewWriting(text,{papers:[{id:'p'}],evidences:[{...p.evidences[0],status:'analysis'}]}).percent,null);
  });
  await test('original numeric citation checks remain active',()=>{
    assert.ok(analyzeDraft('研究表明[2]。\n参考文献\n[1] A 2025',p).some(i=>i.title.includes('[2]')));
  });
});
await withModules(async ({load,types})=>{
  const {createReview}=await load('lib/draft-review');
  await test('full text matches preserve original offsets, punctuation and page attribution',()=>{
    const draft='前缀：ABC DEFGHIJK，LMNOPQRSTUVWXYZ。后记';
    const review=createReview(draft,types.createProject('test'));
    review.compare('abcdefghijklmnopqrstuvwxyz','Paper · 第 7 页');
    const r=review.finish();const hit=r.matches[0];
    assert.equal(hit.source,'Paper · 第 7 页');assert.equal(r.covered,26);
    assert.equal(draft.slice(hit.start,hit.end),'ABC DEFGHIJK，LMNOPQRSTUVWXYZ');
  });
  const {wordXml}=await load('lib/draft-file');
  await test('invalid Word file is rejected',async()=>{await assert.rejects(wordXml(new Blob(['not a zip'])),/DOCX/)});
});
