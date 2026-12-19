import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';
await withModules(async ({ types, load }) => {
  const { changeProject, exclusiveFiles } = await load('lib/project-actions');
  const a = types.createProject('A'), b = types.createProject('B');
  a.papers = [{id:'shared'}, {id:'only-a'}]; b.papers = [{id:'shared'}];
  const state = { projects: [a,b], activeProjectId: a.id };
  await test('rename preserves id, references and project material', () => {
    const next = changeProject(state, 'rename', '  C ', a.id);
    assert.equal(next.projects[0].name,'C'); assert.equal(next.activeProjectId,a.id);
    assert.equal(next.projects[0].papers,a.papers); assert.equal(a.name,'A');
    assert.throws(() => changeProject(state,'rename',' B ',a.id));
    assert.throws(() => changeProject(state,'create',' ',a.id));
    assert.throws(() => changeProject(state,'delete','',b.id));
  });
  await test('delete switches to neighbor and retains shared PDFs', () => {
    const next = changeProject(state,'delete','',a.id);
    assert.deepEqual(next.projects,[b]); assert.equal(next.activeProjectId,b.id);
    assert.deepEqual(exclusiveFiles(next,a),['only-a']);
    const last = changeProject(next,'delete','',b.id);
    assert.equal(last.projects.length,1); assert.equal(last.projects[0].id,last.activeProjectId);
    assert.notEqual(last.activeProjectId,b.id); assert.equal(last.projects[0].papers.length,0);
  });
  await test('create selects a new blank workspace', () => {
    const next = changeProject(state,'create','C',a.id);
    assert.equal(next.projects[2].name,'C'); assert.equal(next.activeProjectId,next.projects[2].id);
  });
});
