import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

await withModules(async ({ load, types }) => {
  const { appendPaperNote } = await load('lib/notes');
  const project = { ...types.createProject('笔记测试'), papers: [{ id: 'p', title: 'A bilingual paper 中英论文', pageCount: 3, notes: '已有个人笔记' }],
    evidences: [{ id: 'e', paperId: 'p', page: 1, excerpt: '原有证据', status: 'fulltext' }] };
  await test('adding a page excerpt appends a personal note without changing evidence or the original note', () => {
    const saved = appendPaperNote(project, 'p', 2, '  Selected original passage.  ');
    assert.equal(saved.papers[0].notes, '已有个人笔记\n\n【A bilingual paper 中英论文 · PDF 第 2 页】\nSelected original passage.');
    assert.strictEqual(saved.evidences, project.evidences);
    assert.equal(project.papers[0].notes, '已有个人笔记');
    assert.strictEqual(appendPaperNote(saved, 'p', 2, 'Selected original passage.'), saved);
  });
  await test('invalid page, missing paper and empty notes are rejected before mutation', () => {
    for (const page of [0, -1, 1.2, 4, NaN]) assert.throws(() => appendPaperNote(project, 'p', page, 'text'), /页码/);
    assert.throws(() => appendPaperNote(project, 'other', 1, 'text'), /找不到/);
    assert.throws(() => appendPaperNote(project, 'p', 1, '  '), /笔记内容/);
    const saved = appendPaperNote(project, 'p', 1, 'x'.repeat(1500));
    assert.equal(saved.papers[0].notes.match(/x+$/)[0].length, 1000);
  });
});
