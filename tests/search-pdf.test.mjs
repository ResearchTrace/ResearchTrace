import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';
await withModules(async ({load}) => {
  const {searchPdfStatus} = await load('lib/search-pdf');
  const paper = {id:'a',doi:'10.1234/ABC',openAccess:true,openAccessUrl:'https://example.org/article',fullTextStatus:'abstract-only'};
  const remote = {...paper, openAccessPdfUrl:'https://example.org/file.pdf'};
  await test('OA landing page, abstract and invalid links are not PDFs',()=>{
    for (const url of [undefined,'','javascript:void(0)','https://user:pwd@example.org/p.pdf']) assert.equal(searchPdfStatus({...paper,openAccessPdfUrl:url},[]).status,'none');
  });
  await test('valid PDF remains available when saved metadata omitted URL',()=>{
    assert.equal(searchPdfStatus(remote,[]).status,'remote');
    assert.equal(searchPdfStatus(remote,[paper]).preview.openAccessPdfUrl,remote.openAccessPdfUrl);
    assert.equal(searchPdfStatus(paper,[remote]).status,'remote');
  });
  await test('local copy wins by DOI or OpenAlex ID and opens the correct stored file',()=>{
    const saved={id:'local',doi:'10.1234/abc',fullTextStatus:'fulltext',openAlexId:'W1'};
    for(const input of [remote,{id:'b',openAlexId:'W1'}]) {
      const r=searchPdfStatus(input,[saved]);assert.equal(r.status,'local');assert.equal(r.preview.id,'local');assert.equal(r.added,true);
    }
    assert.equal(searchPdfStatus(paper,[{...saved,fullTextStatus:'metadata-only',fullTextFetchStatus:'failed'}]).status,'none');
  });
});
