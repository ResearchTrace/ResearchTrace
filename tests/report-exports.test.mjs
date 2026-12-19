import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { createServer } from 'vite';

// All records and quotations are synthetic. Do not load project config, .env,
// documents, credentials, or browser storage while testing snapshot exports.
const root = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({ root, configFile: false, envFile: false, publicDir: false,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'error' });
const expectedParts = ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels'];
const utf8 = new TextDecoder('utf-8', { fatal: true });
const clone = value => JSON.parse(JSON.stringify(value));
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const accessAttempts = [];

function replaceProperty(object, key, descriptor) {
  const previous = Object.getOwnPropertyDescriptor(object, key);
  Object.defineProperty(object, key, { configurable: true, ...descriptor });
  return () => {
    if (previous) Object.defineProperty(object, key, previous);
    else delete object[key];
  };
}

const restoreAccess = [replaceProperty(globalThis, 'fetch', { value: async () => {
  accessAttempts.push('fetch');
  throw new Error('Network access is forbidden in snapshot export tests');
} })];
for (const key of ['indexedDB', 'localStorage', 'sessionStorage', 'XMLHttpRequest', 'WebSocket']) {
  restoreAccess.push(replaceProperty(globalThis, key, { get() {
    accessAttempts.push(key);
    throw new Error(`Unexpected ${key} access in snapshot export tests`);
  } }));
}

function setFingerprint(report) {
  report.inputFingerprint = sha256(JSON.stringify({ version: 1, projectId: report.projectId,
    projectName: report.projectName, focus: report.focus, paperIds: report.paperIds, papers: report.papers }));
  return report;
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function fixture(dimensions) {
  const quoteA = '本文研究中文文献的可追溯比较方法，提出基于来源归属和连续原文摘录的框架，使用固定数据划分进行评价，所有结论仍需人工复核。';
  const quoteB = '这份合成摘要介绍文献比较的数据集和评价指标，说明实验条件以及研究局限，全文尚未纳入本次材料范围，不能据此判断全文结论。';
  const fileHash = 'a'.repeat(64);
  const sourceA = { key: 'p1-s1', paperId: 'paper-a', text: `${quoteA}\n\n保留材料末尾标记甲。`, kind: 'fulltext',
    page: 7, paragraph: 2, fileHash };
  const sourceB = { key: 'p2-s1', paperId: 'paper-b', text: `${quoteB}\n\n保留材料末尾标记乙。`, kind: 'abstract', paragraph: 3 };
  sourceA.textHash = sha256(sourceA.text);
  sourceB.textHash = sha256(sourceB.text);
  const citationA = { paperId: 'paper-a', sourceKey: sourceA.key, quote: quoteA };
  const citationB = { paperId: 'paper-b', sourceKey: sourceB.key, quote: quoteB };
  const papers = [
    { paperId: 'paper-a', title: '中文文献甲 & 可追溯分析', titleOriginal: 'Synthetic source-backed comparison',
      authors: ['合成作者甲', 'Synthetic Author'], year: 2026, venue: '合成期刊甲', doi: '10.0000/synthetic-a',
      source: 'OpenAlex', sourceUrl: 'https://example.invalid/paper-a', citationCount: 0,
      citationCountDate: '2026-12-01', publicationDate: '2026-02-01', workType: 'article',
      issn: ['1234-5678', '2345-6789'], issnL: '1234-5678', metadataStatus: 'verified',
      metadataCheck: { version: 1, status: 'verified', checkedAt: '2026-12-01T12:00:00.000Z', provider: 'Crossref',
        recordUrl: 'https://example.invalid/metadata-a', doi: '10.0000/synthetic-a', fingerprint: 'synthetic-metadata-only',
        checks: { doi: true, title: true, authors: true, year: true }, reasons: ['合成核验记录，未经导出重新核验'] },
      journalIndexes: [{ index: 'SCIE', issn: '1234-5678', year: 2026, source: '合成收录表甲', version: 'index-v1' }],
      journalQuartiles: [{ system: 'jcr', issn: '1234-5678', year: 2026, category: '合成学科', quartile: 2,
        source: '合成分区表甲', version: 'ranking-v1' }], fileHash, fullTextStatus: 'fulltext', materialStatus: 'fulltext',
      materialNote: '仅使用已保存的第七页材料片段。', sampled: true, sources: [sourceA] },
    { paperId: 'paper-b', title: '中文文献乙，仅摘要', authors: ['合成作者乙'], year: 2025, venue: '合成会议乙',
      doi: '10.0000/synthetic-b', source: '手动录入', metadataStatus: 'needs-review', fullTextStatus: 'abstract-only',
      materialStatus: 'abstract', materialNote: '仅使用已保存摘要，不能代替全文。', sampled: false, sources: [sourceB] },
  ];
  const report = { version: 1, id: 'synthetic-report-中文', projectId: 'synthetic-project', projectName: '合成文献比较课题',
    focus: '只比较已记录的材料范围', generatedAt: '2026-12-19T12:00:00.000Z', paperIds: papers.map(paper => paper.paperId), mode: 'llm',
    papers, dimensions: clone(dimensions), matrix: papers.map((paper, index) => ({ paperId: paper.paperId,
      cells: Object.fromEntries(dimensions.map(dimension => [dimension.key, { text: `${paper.paperId} 的${dimension.label}合成摘述`,
        citations: [clone(index === 0 ? citationA : citationB)], semanticVerified: false }])) })),
    insights: ['commonality', 'difference', 'check'].map((kind, index) => ({ id: `insight-${index + 1}`, kind,
      statement: ['共同点候选仍需核对实验条件。', '差异候选仅限于这两份材料。', '请补检样本范围及评价指标。'][index],
      paperIds: ['paper-a', 'paper-b'], citations: [clone(citationA), clone(citationB)], semanticVerified: false })),
    comparabilityNote: '数据集、划分与指标可能不同，不直接排列性能优劣。', inputFingerprint: '',
    note: '合成报告。原文匹配不代表语义核验。', usedTokens: 1600, truncated: true, semanticVerified: false,
    futureSnapshotField: { keep: ['未来字段也应完整导出', 0, false] } };
  return setFingerprint(report);
}

// Parse the central directory independently of the production ZIP writer.
// Node's zlib CRC32 checks every local header, central record, and payload.
function inspectZip(value) {
  assert.ok(value instanceof Uint8Array);
  const bytes = Buffer.from(value);
  const end = bytes.length - 22;
  assert.ok(end > 0);
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  assert.equal(bytes.readUInt16LE(end + 4), 0);
  assert.equal(bytes.readUInt16LE(end + 6), 0);
  const count = bytes.readUInt16LE(end + 10);
  assert.equal(bytes.readUInt16LE(end + 8), count);
  assert.equal(bytes.readUInt16LE(end + 20), 0);
  const centralSize = bytes.readUInt32LE(end + 12);
  const centralOffset = bytes.readUInt32LE(end + 16);
  assert.equal(centralOffset + centralSize, end);
  const files = new Map();
  let central = centralOffset;
  let nextLocal = 0;
  for (let index = 0; index < count; index += 1) {
    assert.equal(bytes.readUInt32LE(central), 0x02014b50);
    const flags = bytes.readUInt16LE(central + 8);
    assert.equal(flags, 0x0800, 'UTF-8 names with no encryption or data descriptor');
    assert.equal(bytes.readUInt16LE(central + 10), 0, 'ZIP STORE method');
    const checksum = bytes.readUInt32LE(central + 16);
    const size = bytes.readUInt32LE(central + 24);
    assert.equal(bytes.readUInt32LE(central + 20), size);
    const nameSize = bytes.readUInt16LE(central + 28);
    const extraSize = bytes.readUInt16LE(central + 30);
    const commentSize = bytes.readUInt16LE(central + 32);
    const nameBytes = bytes.subarray(central + 46, central + 46 + nameSize);
    const name = utf8.decode(nameBytes);
    assert.equal(files.has(name), false, 'ZIP member names must be unique');
    assert.equal(bytes.readUInt16LE(central + 34), 0);
    const local = bytes.readUInt32LE(central + 42);
    assert.equal(local, nextLocal);
    assert.equal(bytes.readUInt32LE(local), 0x04034b50);
    assert.equal(bytes.readUInt16LE(local + 6), flags);
    assert.equal(bytes.readUInt16LE(local + 8), 0);
    assert.equal(bytes.readUInt32LE(local + 14), checksum);
    assert.equal(bytes.readUInt32LE(local + 18), size);
    assert.equal(bytes.readUInt32LE(local + 22), size);
    const localNameSize = bytes.readUInt16LE(local + 26);
    const localExtraSize = bytes.readUInt16LE(local + 28);
    assert.deepEqual(bytes.subarray(local + 30, local + 30 + localNameSize), nameBytes);
    const start = local + 30 + localNameSize + localExtraSize;
    const contents = bytes.subarray(start, start + size);
    assert.equal(contents.length, size);
    assert.equal(crc32(contents), checksum, `independent CRC32 for ${name}`);
    files.set(name, utf8.decode(contents));
    nextLocal = start + size;
    central += 46 + nameSize + extraSize + commentSize;
  }
  assert.equal(nextLocal, centralOffset);
  assert.equal(central, end);
  assert.deepEqual([...files.keys()], expectedParts);
  return files;
}

function documentText(xml) {
  return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(([, text]) => text
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')).join('\n');
}

async function captureDownloads(run) {
  const captures = [];
  const revoked = [];
  const timers = [];
  const restores = [
    replaceProperty(globalThis, 'document', { value: { createElement(tag) {
      assert.equal(tag, 'a');
      return { href: '', download: '', removed: false, clicks: 0,
        click() { this.clicks += 1; }, remove() { this.removed = true; } };
    }, body: { append(link) { captures.at(-1).link = link; } } } }),
    replaceProperty(URL, 'createObjectURL', { value(blob) {
      const url = `blob:synthetic-${captures.length}`;
      captures.push({ blob, url });
      return url;
    } }),
    replaceProperty(URL, 'revokeObjectURL', { value(url) { revoked.push(url); } }),
    replaceProperty(globalThis, 'setTimeout', { value(callback, delay) { timers.push({ callback, delay }); return timers.length; } }),
  ];
  try {
    const result = await run();
    assert.deepEqual(revoked, [], 'URLs stay alive until scheduled cleanup');
    assert.equal(timers.length, captures.length);
    for (const timer of timers) { assert.equal(timer.delay, 1000); timer.callback(); }
    assert.deepEqual(revoked, captures.map(capture => capture.url));
    return { result, captures };
  } finally { restores.reverse().forEach(restore => restore()); }
}

try {
  const { reportDocx, reportJson, exportReportWord, exportReportJson } = await vite.ssrLoadModule('/src/lib/report-exports.ts');
  const { ANALYSIS_DIMENSIONS, ANALYSIS_UNAVAILABLE, validateReportSnapshot } = await vite.ssrLoadModule('/src/lib/literature-analysis.ts');
  const report = deepFreeze(fixture(ANALYSIS_DIMENSIONS));

  await test('DOCX ZIP uses STORE with matching central/local records, independent CRC32 and valid UTF-8', async () => {
    assert.equal(validateReportSnapshot(report), true);
    const bytes = await reportDocx(report);
    const files = inspectZip(bytes);
    assert.deepEqual(await reportDocx(report), bytes, 'the same immutable snapshot has deterministic output');
    for (const xml of files.values()) assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>/);
    const xml = files.get('word/document.xml');
    const text = documentText(xml);
    for (const expected of ['中文文献甲 & 可追溯分析', '中文文献乙，仅摘要', '合成作者甲', '合成期刊甲', '合成会议乙',
      '10.0000/synthetic-a', 'OpenAlex', 'Crossref', '合成收录表甲', 'index-v1', '合成分区表甲', 'ranking-v1', 'SCIE',
      '2026-12-01', '2026-02-01', '1234-5678', '材料范围', '文件版本哈希', '材料已抽样或截断', '保留材料末尾标记甲。',
      '保留材料末尾标记乙。', '全文原文已定位', '仅摘要原文已定位', '第 7 页', '摘要段落 3', '共同主题', '方法差异',
      '待验证问题', '报告摘要与范围', '材料范围：', '整理结果：', '证据定位：', '状态：', '引句：', report.inputFingerprint, report.papers[0].sources[0].textHash, report.papers[0].fileHash]) assert.ok(text.includes(expected), expected);
    assert.ok((xml.match(/<w:tbl>/g) ?? []).length >= 8, 'summary, per-paper metadata, sources and insights are real tables');
    assert.match(files.get('word/styles.xml'), /w:ascii="Arial"/);
    assert.match(files.get('word/styles.xml'), /w:eastAsia="DengXian"/);
    assert.match(files.get('_rels/.rels'), /Target="word\/document\.xml"/);
    assert.match(files.get('word/_rels/document.xml.rels'), /Type="[^\"]*\/styles" Target="styles\.xml"/);
    assert.doesNotMatch([...files.values()].join('\n'), /TargetMode="External"|<w:altChunk\b|<w:hyperlink\b|<!DOCTYPE|<!ENTITY/);
  });

  await test('independent Python standard library validates ZIP, every XML part, OOXML tables and relationships', async t => {
    const executable = ['python', 'python3', 'py'].find(command => {
      const result = spawnSync(command, ['-I', '-c', 'import sys, zipfile, xml.etree.ElementTree'], { encoding: 'utf8', timeout: 10000 });
      return !result.error && result.status === 0;
    });
    if (!executable) { t.skip('No system Python available for the additional standard-library XML cross-check'); return; }
    const script = `
import io, json, sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    assert archive.testzip() is None
    assert len(archive.infolist()) == 5
    assert all(info.compress_type == zipfile.ZIP_STORED for info in archive.infolist())
    parts = {name: ET.fromstring(archive.read(name).decode('utf-8', errors='strict')) for name in archive.namelist()}
w = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
r = {'r': 'http://schemas.openxmlformats.org/package/2006/relationships'}
c = {'c': 'http://schemas.openxmlformats.org/package/2006/content-types'}
text = lambda element: ''.join(element.itertext())
document = parts['word/document.xml']
assert document.tag == '{' + w['w'] + '}document'
body = document.find('w:body', w)
assert body is not None
all_tables = body.findall('w:tbl', w)
summary = next(table for table in all_tables if text(table.find('w:tr/w:tc', w)) == '论文')
assert len(summary.findall('w:tr', w)) == 3
assert all(len(row.findall('w:tc', w)) == 7 for row in summary.findall('w:tr', w))
assert [text(cell) for cell in summary.find('w:tr', w).findall('w:tc', w)] == ['论文', '研究问题', '研究方法', '数据集', '评价指标', '主要结果', '研究局限']
document_text = text(document)
assert document_text.count('整理结果：') == 12
assert document_text.count('证据定位：') == 12
assert document_text.count('引句：') == 12
assert not any(text(table.find('w:tr/w:tc', w)) == '分析维度' for table in all_tables)
insights = next(table for table in all_tables if text(table.find('w:tr/w:tc', w)) == '类型与编号')
assert len(insights.findall('w:tr', w)) == 4
for table in all_tables:
    assert table.find('w:tblPr/w:tblCellMar', w) is not None
    assert table.find('w:tr/w:trPr/w:tblHeader', w) is not None
    assert all(row.find('w:trPr/w:cantSplit', w) is not None for row in table.findall('w:tr', w))
    assert all(cell.find('w:p', w) is not None for cell in table.findall('w:tr/w:tc', w))
rels = parts['_rels/.rels'].findall('r:Relationship', r)
assert len(rels) == 1 and rels[0].get('Target') == 'word/document.xml'
styles = parts['word/_rels/document.xml.rels'].findall('r:Relationship', r)
assert len(styles) == 1 and styles[0].get('Target') == 'styles.xml'
assert styles[0].get('Type').endswith('/styles')
overrides = {entry.get('PartName'): entry.get('ContentType') for entry in parts['[Content_Types].xml'].findall('c:Override', c)}
assert overrides['/word/document.xml'].endswith('wordprocessingml.document.main+xml')
assert overrides['/word/styles.xml'].endswith('wordprocessingml.styles+xml')
print(json.dumps({'parts': list(parts), 'tables': len(all_tables)}, ensure_ascii=False))
`;
    const result = spawnSync(executable, ['-I', '-c', script], { input: Buffer.from(await reportDocx(report)), encoding: 'utf8', timeout: 20000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).parts, expectedParts);
    assert.ok(JSON.parse(result.stdout).tables >= 8);
  });

  await test('JSON preserves the complete frozen snapshot and exposes bounded verification results', async () => {
    const raw = await reportJson(report);
    assert.match(raw, /中文文献甲/);
    const exported = JSON.parse(raw);
    assert.equal(exported.format, 'researchtrace-analysis-report-v1');
    assert.deepEqual(exported.snapshot, report);
    assert.deepEqual(exported.snapshot.futureSnapshotField, report.futureSnapshotField);
    assert.equal(exported.snapshot.papers[0].citationCount, 0);
    assert.equal(exported.validation.shapeValid, true);
    assert.equal(exported.validation.snapshotValid, true);
    assert.equal(exported.validation.snapshotStatus, 'valid');
    assert.equal(exported.validation.inputFingerprint.status, 'verified');
    assert.equal(exported.validation.inputFingerprint.actual, report.inputFingerprint);
    assert.equal(exported.validation.hashAlgorithm, 'SHA-256');
    assert.equal(exported.validation.semanticVerified, false);
    assert.equal(exported.validation.originalFilesChecked, false);
    assert.equal(exported.validation.currentProjectChecked, false);
    const checks = exported.validation.referenceConsistency;
    assert.equal(checks.status, 'consistent');
    assert.deepEqual(checks.issues, []);
    assert.deepEqual(checks.sources.map(source => source.status), ['fulltext', 'abstract']);
    assert.deepEqual(checks.sources.map(source => source.fileVersionStatus), ['consistent-in-snapshot', 'not-applicable']);
    for (const source of checks.sources) {
      const input = report.papers.find(paper => paper.paperId === source.paperId).sources.find(item => item.key === source.sourceKey);
      assert.equal(source.textHash.status, 'verified');
      assert.equal(source.textHash.actual, sha256(input.text));
    }
    assert.equal(checks.citations.length, 18);
    assert.ok(checks.citations.every(citation => ['fulltext', 'abstract'].includes(citation.status)));
    const text = documentText(inspectZip(await reportDocx(report)).get('word/document.xml'));
    assert.ok(text.includes('semanticVerified = false'));
    assert.ok(text.includes('未读取或重算原始文件'));
    assert.ok(text.includes('未验证分析语义'));
    assert.equal(Object.isFrozen(report.papers[0].metadataCheck.reasons), true);
    assert.equal(Object.isFrozen(report.matrix[0].cells.method.citations[0]), true);
  });

  await test('Word and JSON detach the same input snapshot before the first asynchronous hash operation', async () => {
    const input = clone(report);
    const expected = clone(input);
    const jsonPromise = reportJson(input);
    const docxPromise = reportDocx(input);
    input.projectName = 'Changed after export started';
    input.papers[0].title = 'Changed after export started';
    input.papers[0].sources[0].text = 'Changed after export started';
    input.papers[0].metadataCheck.reasons.push('Changed after export started');
    input.papers[0].journalIndexes[0].version = 'Changed after export started';
    const [json, bytes] = await Promise.all([jsonPromise, docxPromise]);
    assert.deepEqual(JSON.parse(json).snapshot, expected);
    assert.equal(JSON.parse(json).validation.snapshotValid, true);
    const text = documentText(inspectZip(bytes).get('word/document.xml'));
    for (const value of [expected.projectName, expected.papers[0].title, expected.papers[0].sources[0].text.split('\n')[0], expected.inputFingerprint]) assert.ok(text.includes(value));
    assert.doesNotMatch(text, /Changed after export started/);
    assert.equal(Object.isFrozen(input), false);
    assert.equal(Object.isFrozen(input.papers[0].metadataCheck.reasons), false);
  });

  await test('source SHA-256 is recomputed even when the shape guard and input fingerprint pass', async () => {
    const input = clone(report);
    input.papers[0].sources[0].textHash = '0'.repeat(64);
    setFingerprint(input);
    assert.equal(validateReportSnapshot(input), true, 'the synchronous guard only validates hash format');
    const exported = JSON.parse(await reportJson(input));
    assert.deepEqual(exported.snapshot, input);
    assert.equal(exported.validation.inputFingerprint.status, 'verified');
    const source = exported.validation.referenceConsistency.sources[0];
    assert.equal(source.textHash.status, 'mismatch');
    assert.equal(source.textHash.expected, '0'.repeat(64));
    assert.equal(source.textHash.actual, sha256(input.papers[0].sources[0].text));
    assert.equal(source.status, 'pending-verification');
    assert.equal(exported.validation.snapshotValid, false);
    assert.equal(exported.validation.referenceConsistency.status, 'pending-verification');
    assert.ok(exported.validation.referenceConsistency.issues.some(issue => issue.code === 'source-text-hash'));
    assert.ok(exported.validation.referenceConsistency.citations.filter(citation => citation.paperId === 'paper-a').every(citation => citation.status === 'pending-verification'));
    const text = documentText(inspectZip(await reportDocx(input)).get('word/document.xml'));
    assert.ok(text.includes('SHA-256 重算未通过'));
    assert.ok(text.includes('待核验'));
    assert.doesNotMatch(text, /全文原文已定位/);
  });

  await test('input fingerprint mismatch is pending in both formats while preserving the supplied snapshot', async () => {
    const input = clone(report);
    input.papers[0].venue = '生成后被修改的期刊快照';
    assert.equal(validateReportSnapshot(input), true);
    const exported = JSON.parse(await reportJson(input));
    assert.deepEqual(exported.snapshot, input);
    assert.equal(exported.validation.shapeValid, true);
    assert.equal(exported.validation.inputFingerprint.status, 'mismatch');
    assert.equal(exported.validation.snapshotStatus, 'pending-verification');
    assert.ok(exported.validation.referenceConsistency.citations.every(citation => citation.status === 'pending-verification'));
    const text = documentText(inspectZip(await reportDocx(input)).get('word/document.xml'));
    assert.ok(text.includes('生成后被修改的期刊快照'));
    assert.ok(text.includes('输入快照指纹未通过 SHA-256 重算校验'));
    assert.doesNotMatch(text, /通过报告内部一致性检查|全文原文已定位|仅摘要原文已定位/);
  });

  await test('ownership, quote, version and file-hash failures remain visible as pending verification', async t => {
    const cases = [
      ['citation owner', input => { input.matrix[0].cells.method.citations[0].paperId = 'paper-b'; }, 'citation-reference'],
      ['unknown source', input => { input.matrix[0].cells.method.citations[0].sourceKey = 'missing-source'; }, 'citation-reference'],
      ['quote mismatch', input => { input.matrix[0].cells.method.citations[0].quote = '这段合成文字并不出现在任何来源材料中，因此不能被认定为连续原文证据，必须保留待核验状态。'; }, 'citation-reference'],
      ['source owner', input => { input.papers[0].sources[0].paperId = 'paper-b'; }, 'source-reference'],
      ['duplicate source key', input => { input.papers[1].sources[0].key = input.papers[0].sources[0].key; }, 'snapshot-invalid'],
      ['file version mismatch', input => { input.papers[0].sources[0].fileHash = 'b'.repeat(64); }, 'source-reference'],
      ['missing file hashes', input => { delete input.papers[0].fileHash; delete input.papers[0].sources[0].fileHash; }, 'source-reference'],
      ['invalid file-hash format', input => { input.papers[0].fileHash = input.papers[0].sources[0].fileHash = 'legacy-non-sha256'; }, 'source-reference'],
      ['invalid text-hash format', input => { input.papers[0].sources[0].textHash = 'invalid'; }, 'source-text-hash'],
      ['unsupported version', input => { input.version = 2; }, 'report-version'],
      ['insight outside selection', input => { input.insights[0].paperIds.push('outside-paper'); }, 'insight-ownership'],
    ];
    for (const [name, mutate, code] of cases) await t.test(name, async () => {
      const input = clone(report);
      mutate(input);
      setFingerprint(input);
      const exported = JSON.parse(await reportJson(input));
      assert.deepEqual(exported.snapshot, input);
      assert.equal(exported.validation.snapshotValid, false);
      assert.equal(exported.validation.snapshotStatus, 'pending-verification');
      assert.equal(exported.validation.referenceConsistency.status, 'pending-verification');
      assert.ok(exported.validation.referenceConsistency.issues.some(issue => issue.code === code), code);
      const text = documentText(inspectZip(await reportDocx(input)).get('word/document.xml'));
      assert.ok(text.includes('待核验事项'));
      assert.ok(text.includes('待核验'));
      assert.doesNotMatch(text, /通过报告内部一致性检查/);
    });
  });

  await test('unavailable Web Crypto never fabricates successful hash verification or prevents export', async () => {
    const restoreCrypto = replaceProperty(globalThis, 'crypto', { value: {} });
    try {
      const exported = JSON.parse(await reportJson(report));
      assert.equal(exported.validation.shapeValid, true);
      assert.equal(exported.validation.snapshotValid, false);
      assert.equal(exported.validation.inputFingerprint.status, 'unavailable');
      assert.equal(exported.validation.inputFingerprint.actual, null);
      assert.ok(exported.validation.referenceConsistency.sources.every(source => source.textHash.status === 'unavailable' && source.status === 'pending-verification'));
      const text = documentText(inspectZip(await reportDocx(report)).get('word/document.xml'));
      assert.ok(text.includes('待核验'));
      assert.doesNotMatch(text, /通过报告快照校验|通过报告内部一致性检查|全文原文已定位|仅摘要原文已定位/);
    } finally { restoreCrypto(); }
  });

  await test('XML escapes snapshot text, removes forbidden controls and preserves Unicode without active content', async () => {
    const input = clone(report);
    input.papers[0].title = '中文 & <w:altChunk r:id="evil"/> "引号" \'单引号\'\u0000\u000b\u001f\u007f\u0085\ud800 𠀀 😀';
    input.papers[0].sources[0].text += '\r\n\t<script>合成文本 & 引号 " \'</script>\u0001\ufffe\uffff';
    input.papers[0].sources[0].textHash = sha256(input.papers[0].sources[0].text);
    setFingerprint(input);
    const exported = JSON.parse(await reportJson(input));
    assert.deepEqual(exported.snapshot, input, 'JSON retains the exact original snapshot, including escaped controls');
    const files = inspectZip(await reportDocx(input));
    const xml = files.get('word/document.xml');
    assert.ok(xml.includes('&lt;w:altChunk r:id=&quot;evil&quot;/&gt;'));
    assert.ok(xml.includes('&lt;script&gt;合成文本 &amp; 引号 &quot; &apos;&lt;/script&gt;'));
    assert.ok(xml.includes('&apos;单引号&apos;'));
    assert.ok(xml.includes('𠀀 😀'));
    assert.ok(xml.includes('\ufffd'));
    assert.match(xml, /<w:br\/>/);
    assert.match(xml, /<w:tab\/>/);
    assert.doesNotMatch(xml, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/u);
    assert.doesNotMatch(xml, /[\ud800-\udfff]/u);
    assert.doesNotMatch(xml, /<w:altChunk\b|<script\b|<!DOCTYPE|<!ENTITY/);
  });

  await test('local reports retain unavailable materials and missing metadata without inventing insights', async () => {
    const input = clone(report);
    input.mode = 'local';
    input.insights = [];
    const unavailable = { paperId: 'paper-c', title: '合成文献丙，无可用材料', authors: [], fullTextStatus: 'metadata-only',
      materialStatus: 'unavailable', materialNote: '未读取到可用的已保存分页全文或摘要。', sampled: false, sources: [] };
    input.paperIds.push(unavailable.paperId);
    input.papers.push(unavailable);
    input.matrix.push({ paperId: unavailable.paperId, cells: Object.fromEntries(ANALYSIS_DIMENSIONS.map(({ key }) => [key,
      { text: ANALYSIS_UNAVAILABLE, citations: [], semanticVerified: false }])) });
    setFingerprint(input);
    assert.equal(validateReportSnapshot(input), true);
    const exported = JSON.parse(await reportJson(input));
    assert.deepEqual(exported.snapshot, input);
    assert.equal(exported.validation.snapshotValid, true);
    assert.deepEqual(exported.snapshot.insights, []);
    assert.equal(Object.hasOwn(exported.snapshot.papers[2], 'metadataCheck'), false);
    assert.equal(exported.validation.referenceConsistency.sources.length, 2);
    const text = documentText(inspectZip(await reportDocx(input)).get('word/document.xml'));
    assert.ok(text.includes(unavailable.title));
    assert.ok(text.includes('无可用材料'));
    assert.ok(text.includes('快照未提供跨论文分析。'));
    assert.ok(text.includes('未记录'));
    assert.doesNotMatch(text, /共同主题|方法差异|待验证问题/);
  });

  await test('browser download wrappers preserve the same snapshot, correct MIME, safe filenames and URL cleanup', async () => {
    const input = clone(report);
    input.id = '../合成:/报告?*<>|"\\. ';
    const { captures, result } = await captureDownloads(async () => [await exportReportWord(input), await exportReportJson(input)]);
    assert.deepEqual(result, [undefined, undefined]);
    assert.equal(captures.length, 2);
    assert.equal(captures[0].blob.type, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert.equal(captures[1].blob.type, 'application/json;charset=utf-8');
    assert.deepEqual(new Uint8Array(await captures[0].blob.arrayBuffer()), await reportDocx(input));
    assert.deepEqual(JSON.parse(await captures[1].blob.text()).snapshot, input);
    for (const [index, capture] of captures.entries()) {
      assert.match(capture.link.download, index === 0 ? /^ResearchTrace-.*\.docx$/ : /^ResearchTrace-.*\.json$/);
      assert.doesNotMatch(capture.link.download, /[\\/:*?"<>|\u0000-\u001f]/);
      assert.equal(capture.link.href, capture.url);
      assert.equal(capture.link.clicks, 1);
      assert.equal(capture.link.removed, true);
    }
    inspectZip(new Uint8Array(await captures[0].blob.arrayBuffer()));
  });

  await test('all export paths finish without network, storage, credentials or live document access', async () => {
    await reportDocx(report);
    await reportJson(report);
    await captureDownloads(async () => { await exportReportWord(report); await exportReportJson(report); });
    assert.deepEqual(accessAttempts, []);
  });
} finally {
  restoreAccess.reverse().forEach(restore => restore());
  await vite.close();
}
