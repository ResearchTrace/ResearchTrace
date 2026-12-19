import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';
await withModules(async ({load,types,migration})=>{
  const {tryPdfSources,openAlexLinks,unpaywallLinks}=await load('lib/pdf-sources');
  const {mapOpenAlexWork}=await load('lib/openalex');
  const first='https://publisher.org/first.pdf',second='https://repository.org/second.pdf';
  const work={id:'https://openalex.org/W123',title:'test',open_access:{is_oa:true},best_oa_location:{pdf_url:first},locations:[{is_oa:true,pdf_url:first+'#page=4'},{is_oa:false,pdf_url:'https://private.example/file'},{is_oa:true,pdf_url:second},{is_oa:true,landing_page_url:'https://arxiv.org/abs/1706.03762'}]};
  const p=mapOpenAlexWork(work);
  await test('OA alternatives deduplicate and accept only explicitly associated arXiv records',()=>{
    assert.deepEqual(openAlexLinks(work),[first,second,'https://arxiv.org/pdf/1706.03762']);
    assert.equal(mapOpenAlexWork({...work,best_oa_location:null}).openAccessPdfUrl,first);
    assert.deepEqual(openAlexLinks({locations:[{is_oa:true,landing_page_url:'https://arxiv.org.invalid/abs/1706.03762'}]}),[]);
  });
  await test('failed parse continues to second URL and stops at first success',async()=>{
    const calls=[]; const r=await tryPdfSources(p,async url=>{calls.push(url);if(url===first)throw Error('403');return 'parsed'});
    assert.deepEqual(calls,[first,second]); assert.equal(r.url,second);
  });
  await test('cancel and maximum source count',async()=>{
    let count=0;const c=new AbortController();await assert.rejects(tryPdfSources(p,async()=>{count++;c.abort()},c.signal),{name:'AbortError'});assert.equal(count,1);
    count=0;await assert.rejects(tryPdfSources({...p,pdfAlternatives:Array.from({length:9},(_,i)=>second+i)},async()=>{count++;throw Error('bad')}),/5 个/);assert.equal(count,5);
  });
  await test('Unpaywall only uses exact DOI and public PDF links',async t=>{
    let doi='10.1000/other';const mock=t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,doi,is_oa:true,oa_locations:[{url_for_pdf:second}]}));
    assert.deepEqual(await unpaywallLinks('invalid'),[]);assert.equal(mock.mock.callCount(),0);
    assert.deepEqual(await unpaywallLinks('10.1000/test'),[]);
    doi='10.1000/test';assert.deepEqual(await unpaywallLinks(doi),[second]);
    const [url,opts]=mock.mock.calls[0].arguments;
    assert.equal(url,'https://kazuha2336-researchtrace-ai.ms.show/api/unpaywall?doi=10.1000%2Ftest');
    assert.equal(opts.credentials,'omit');assert.equal(opts.referrerPolicy,'no-referrer');
  });
  await test('failed OpenAlex PDF triggers the proxy; duplicates skipped and outages tolerated',async t=>{
    const doi='10.1000/test';const mock=t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,doi,is_oa:true,oa_locations:[{url_for_pdf:first},{url_for_pdf:second}]}));
    const calls=[];const paper={doi,openAccessPdfUrl:first,pdfAlternatives:[]};
    const result=await tryPdfSources(paper,async url=>{calls.push(url);if(url===first)throw Error('403');return 'parsed'});
    assert.deepEqual(calls,[first,second]);assert.equal(result.url,second);assert.equal(mock.mock.callCount(),1);
    mock.mock.mockImplementation(async()=>new Response('',{status:503}));
    assert.deepEqual(await unpaywallLinks(doi),[]);
  });
  await test('old records remain usable; invalid links are not restored',()=>{
    const project={...types.createProject('test'),schemaVersion:8,papers:[{...p,pdfAlternatives:[first,second,'javascript:alert(1)','http://127.0.0.1/private']} ]};
    assert.deepEqual(migration.migrateProjectData(project).papers[0].pdfAlternatives,[second]);
  });
});
