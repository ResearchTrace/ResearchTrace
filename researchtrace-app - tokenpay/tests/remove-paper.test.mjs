import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';
await withModules(async ({ types, load }) => {
  const { removePaper } = await load('lib/remove-paper');
  const { exclusiveFiles } = await load('lib/project-actions');
  const p = types.createProject('test');
  p.papers = [{ id: 'a' }, { id: 'b', notes:'keep' }];
  p.evidences = [{id:'ea',paperId:'a'}, {id:'eb',paperId:'b'}];
  p.analysisReport = { paperIds:['a','b'] }; p.analysisSelection = ['a','b'];
  p.workflow = { paperIds:['a','b'] }; p.comparisons = {a:{},b:{}};
  p.gaps = [{ evidenceIds:['ea','eb'], paperIds:['a','b'], status:'reviewed' }];
  p.outline[0].evidenceIds = ['ea']; p.previousOutline = p.outline;
  p.directions = [{paperIds:['a','b']}];
  await test('remove a paper without touching other papers or original snapshot', () => {
    const n = removePaper(p,'a');
    assert.deepEqual(n.papers,[p.papers[1]]); assert.equal(p.papers.length,2);
    assert.deepEqual(n.evidences,[p.evidences[1]]); assert.deepEqual(n.gaps[0].evidenceIds,['eb']);
    assert.equal(n.gaps[0].status,'draft'); assert.deepEqual(n.previousOutline[0].evidenceIds,[]);
    assert.equal(n.outline[0].status,'needs-evidence'); assert.deepEqual(n.directions[0].paperIds,['b']);
    assert.equal(n.analysisReport,undefined); assert.equal(n.workflow,undefined);
    assert.deepEqual(n.analysisSelection,['b']); assert.deepEqual(n.analysisReportSelection,['b']);
    assert.deepEqual(Object.keys(n.comparisons),['b']); assert.throws(()=>removePaper(n,'a'));
    assert.deepEqual(exclusiveFiles({projects:[n]},p),['a']);
    assert.deepEqual(exclusiveFiles({projects:[n,{papers:[{id:'a'}]}]},p),[]);
  });
  await test('unrelated reports survive; last paper can be removed', () => {
    const report = {paperIds:['b','c']}; const n = removePaper({...p,analysisReport:report},'a');
    assert.equal(n.analysisReport,report); assert.equal(removePaper(n,'b').papers.length,0);
  });
});
