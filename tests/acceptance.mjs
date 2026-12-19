import assert from 'node:assert/strict';
import { parseSamples, withLoopback, withModules } from './harness.mjs';

const args = process.argv.slice(2);
const live = args[0] === '--llm';
if (live) args.shift();

await withModules(async ({ load, types, llm, review, migration }) => {
  const { runProjectWorkflow } = await load('lib/workflow');
  const { comparisonKeys, isResultSection, PLAN_CLAIM, BOUNDARY_PHRASE } = await load('lib/synthesis');
  const { papers, pages } = await parseSamples(args, load);
  const ids = papers.map(p => p.id);
  const input = { ...types.createProject('公开文献验收', '目标检测与注意力机制：小目标识别及计算开销'), papers };
  const checks = [];
  const check = (name, valid) => { if (!valid) checks.push(name); };
  async function run() {
    if (live) {
      const health = await llm.getLLMHealth();
      if (!health.ready) throw new Error('代理未连接真实模型；本次不能计为 LLM 验收。');
    }
    const modes = new Set();
    const commits = [];
    const record = (flow, project) => {
      commits.push([flow.stage, flow.status, flow.completedPaperIds.length]);
      for (const paper of project.papers) {
        if (!paper.readingReview || modes.has(paper.id)) continue;
        modes.add(paper.id);
        const r = paper.readingReview;
        const filled = review.REVIEW_DIMENSIONS.filter(({ key }) => r[key]?.trim() && !['未报告','待补证'].includes(r[key])).length;
        const hits = new Set(r.evidence.map(e => e.dimension)).size;
        const correct = r.evidence.filter(e => {
          const src = project.evidences.find(item => item.id === e.evidenceId);
          return src && src.paperId === paper.id && src.page === e.page && src.excerpt === e.snippet &&
            pages[paper.id].some(p => e.page === p.page && review.normalizeEvidenceText(p.text).includes(review.normalizeEvidenceText(e.snippet)));
        }).length;
        console.log('REVIEW', JSON.stringify({ id:paper.id, pages:paper.pageCount, mode:r.mode, filled, hits, matched:correct, quotes:r.evidence.length, used_tokens:r.used_tokens,truncated:r.truncated,pending:r.pendingEvidenceDimensions }));
        check(paper.id + ' mode', r.mode === (live ? 'llm' : 'local'));
        check(paper.id + ' coverage', filled >= 5 && hits >= 5 && correct === r.evidence.length);
      }
    };
    const getPages = async id => pages[id];
    let current = input;
    if (!live) {
      const controller = new AbortController();
      let checkpoint;
      await assert.rejects(runProjectWorkflow(input, ids, (flow, project) => {
        if (flow.status === 'running' && flow.completedPaperIds.length === 1 && !checkpoint) {
          checkpoint = structuredClone(project);
          controller.abort();
        }
      }, controller.signal, 'local', true, getPages), { name: 'AbortError' });
      current = migration.migrateWorkspaceState({projects:[checkpoint],activeProjectId:checkpoint.id}, true).projects[0];
      assert.equal(current.workflow.status, 'paused');
      assert.deepEqual(current.workflow.completedPaperIds, [ids[0]]);
      console.log('RESUME', 'Interrupted after first review; resuming from persisted snapshot.');
    }
    const result = await runProjectWorkflow(current, ids, record, undefined, live ? 'llm' : 'local', !live, getPages);
    assert.equal(result.workflow.status, 'completed');
    if (!live) assert.deepEqual(current.papers[0].readingReview, result.papers[0].readingReview);
    console.log('STAGES', JSON.stringify({mode:result.workflow.mode, stages:result.workflow.stageModes, commits:commits.length}));
    const cells = ids.flatMap(id => Object.values(comparisonKeys).map(key => {
      const value = result.comparisons[id][key];
      const ref = result.comparisonSources[id][key];
      const ev = result.evidences.find(e => e.id === ref?.evidenceId);
      const valid = !!(ev && ev.paperId === id && ref.paperId === id && ev.page === ref.page && ref.snippet &&
        review.matchPage(ref.snippet, pages[id], ref.page) === ref.page && review.normalizeEvidenceText(ev.excerpt) === review.normalizeEvidenceText(ref.snippet));
      return {valid, filled:!!value?.trim(), missing:value === '未报告', source:ref?.source};
    }));
    const backed = cells.filter(c => c.valid).length;
    const llmBacked = cells.filter(c => c.valid && c.source === 'LLM').length;
    console.log('MATRIX', JSON.stringify({total:cells.length, filled:cells.filter(c=>c.filled).length, notReported:cells.filter(c=>c.missing).length, backed, llmBacked, percent:100*backed/cells.length}));
    check('matrix', cells.length === 18 && cells.every(c=>c.filled && (c.missing || c.valid)) && backed >= 15);
    check('matrix LLM', !live || llmBacked >= 15);
    const evidenceIds = new Set(result.evidences.map(item=>item.id));
    const validGap = result.gaps.filter(g => [g.statement,g.importance,g.feasibility,g.risks,g.counterEvidence,g.nextStep].every(x => x?.trim()) && g.statement.startsWith(BOUNDARY_PHRASE) && g.paperIds.length && g.paperIds.every(id => ids.includes(id)) && g.evidenceIds.every(id => evidenceIds.has(id))).length;
    const banned = (JSON.stringify(result.gaps).match(/尚无研究|首次提出|全球首创/g) ?? []).length;
    console.log('GAPS',JSON.stringify({count:result.gaps.length,validGap,banned,linked:result.gaps.filter(g=>g.evidenceIds.length).length}));
    check('gaps', validGap >= 2 && validGap <= 3 && validGap === result.gaps.length && !banned);
    const refs = result.outline.flatMap(n=>n.evidenceIds);
    const valid = refs.filter(id=>evidenceIds.has(id)).length;
    const results = result.outline.filter(n => isResultSection(n.section)).map(n=>n.claim);
    console.log('OUTLINE', JSON.stringify({nodes:result.outline.length,results,refs:refs.length,unique:new Set(refs).size,valid}));
    check('outline', result.outline.length>=10 && valid && valid===refs.length && results.length && results.every(x=>x===PLAN_CLAIM));
    check('source', !live || result.workflow.stageModes.gaps==='llm' && result.workflow.stageModes.outline==='llm');
    if (checks.length) throw new Error('未达标：' + checks.join(', '));
  }
  if (live) await withLoopback(run); else await run();
});
