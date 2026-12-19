import { reportCitationStatus, validateReportSnapshot } from './literature-analysis';
import type { AnalysisCitation, AnalysisReport } from './literature-analysis';

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_RELS_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TEXT_ENCODER = new TextEncoder();
const FONT_XML = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="DengXian" w:cs="Arial"/>';
const PAGE_CONTENT_WIDTH = 13958;

/** Keep XML 1.0 text and replace unpaired UTF-16 surrogates with valid Unicode. */
function cleanXmlText(value: string): string {
  let result = '';
  for (const character of value) {
    const point = character.codePointAt(0)!;
    if (point >= 0xd800 && point <= 0xdfff) result += '\ufffd';
    else if (point === 9 || point === 10 || point === 13
      || (point >= 0x20 && point <= 0x7e)
      || (point >= 0xa0 && point <= 0xd7ff)
      || (point >= 0xe000 && point <= 0xfffd)
      || point >= 0x10000) result += character;
  }
  return result;
}

function escapeXml(value: string): string {
  return cleanXmlText(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[character]!);
}

function paragraph(text: string, style = 'Normal'): string {
  const parts = cleanXmlText(text).replace(/\r\n?/g, '\n').split(/(\n|\t)/);
  const runs = parts.map(part => part === '\n' ? '<w:br/>' : part === '\t' ? '<w:tab/>'
    : `<w:t xml:space="preserve">${escapeXml(part)}</w:t>`).join('');
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r>${runs}</w:r></w:p>`;
}

function table(headers: string[], rows: string[][], widths: number[]): string {
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map(side => `<w:${side} w:val="single" w:sz="4" w:color="C8CFD8"/>`).join('');
  const rowXml = (cells: string[], header: boolean) => `<w:tr><w:trPr>${header ? '<w:tblHeader/>' : ''}<w:cantSplit/></w:trPr>${headers.map((_, index) => (
    `<w:tc><w:tcPr><w:tcW w:w="${widths[index]}" w:type="dxa"/>${header ? '<w:shd w:val="clear" w:color="auto" w:fill="EAF0F6"/>' : ''}<w:vAlign w:val="top"/></w:tcPr>${paragraph(cells[index] || '未记录', header ? 'TableHeader' : 'TableText')}</w:tc>`
  )).join('')}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="${PAGE_CONTENT_WIDTH}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="90" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${rowXml(headers, true)}${rows.map(row => rowXml(row, false)).join('')}</w:tbl>`;
}

function documentStyles(): string {
  return `${XML_HEADER}<w:styles xmlns:w="${WORD_NS}"><w:docDefaults><w:rPrDefault><w:rPr>${FONT_XML}<w:color w:val="000000"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="312" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:widowControl/><w:ind w:firstLine="440"/><w:jc w:val="both"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="120" w:after="240"/><w:ind w:firstLine="0"/><w:jc w:val="left"/></w:pPr><w:rPr>${FONT_XML}<w:b/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="280" w:after="140"/><w:ind w:firstLine="0"/><w:jc w:val="left"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr>${FONT_XML}<w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Heading1"/><w:next w:val="Normal"/><w:pPr><w:spacing w:before="220" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/><w:ind w:firstLine="0"/><w:jc w:val="left"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="TableHeader"><w:name w:val="Table Header"/><w:basedOn w:val="TableText"/><w:rPr><w:b/></w:rPr></w:style></w:styles>`;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A standard ZIP archive using STORE, UTF-8 names, and matching local/central CRC32. */
function zipStore(entries: Array<[string, string]>): Uint8Array {
  const files = entries.map(([name, contents]) => {
    const filename = TEXT_ENCODER.encode(name);
    const bytes = TEXT_ENCODER.encode(contents);
    return { filename, bytes, crc: crc32(bytes), offset: 0 };
  });
  let localSize = 0;
  let centralSize = 0;
  for (const file of files) {
    if (file.filename.length > 0xffff || file.bytes.length >= 0xffffffff) throw new Error('DOCX 文件超出 ZIP32 限制。');
    file.offset = localSize;
    localSize += 30 + file.filename.length + file.bytes.length;
    centralSize += 46 + file.filename.length;
  }
  if (files.length > 0xffff || localSize + centralSize + 22 >= 0xffffffff) throw new Error('DOCX 文件超出 ZIP32 限制。');
  const archive = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(archive.buffer);
  let position = 0;
  for (const file of files) {
    view.setUint32(position, 0x04034b50, true);
    view.setUint16(position + 4, 20, true);
    view.setUint16(position + 6, 0x0800, true);
    view.setUint16(position + 8, 0, true);
    // 1980-01-01 keeps archive bytes deterministic and is a valid DOS date.
    view.setUint16(position + 12, 0x0021, true);
    view.setUint32(position + 14, file.crc, true);
    view.setUint32(position + 18, file.bytes.length, true);
    view.setUint32(position + 22, file.bytes.length, true);
    view.setUint16(position + 26, file.filename.length, true);
    archive.set(file.filename, position + 30);
    archive.set(file.bytes, position + 30 + file.filename.length);
    position += 30 + file.filename.length + file.bytes.length;
  }
  for (const file of files) {
    view.setUint32(position, 0x02014b50, true);
    view.setUint16(position + 4, 20, true);
    view.setUint16(position + 6, 20, true);
    view.setUint16(position + 8, 0x0800, true);
    view.setUint16(position + 10, 0, true);
    view.setUint16(position + 14, 0x0021, true);
    view.setUint32(position + 16, file.crc, true);
    view.setUint32(position + 20, file.bytes.length, true);
    view.setUint32(position + 24, file.bytes.length, true);
    view.setUint16(position + 28, file.filename.length, true);
    view.setUint32(position + 42, file.offset, true);
    archive.set(file.filename, position + 46);
    position += 46 + file.filename.length;
  }
  view.setUint32(position, 0x06054b50, true);
  view.setUint16(position + 8, files.length, true);
  view.setUint16(position + 10, files.length, true);
  view.setUint32(position + 12, centralSize, true);
  view.setUint32(position + 16, localSize, true);
  return archive;
}

type RecordValue = Record<string, unknown>;
type ReferenceStatus = 'fulltext' | 'abstract' | 'pending-verification';
interface ValidationIssue { code: string; path: string; message: string }
interface HashCheck {
  status: 'verified' | 'mismatch' | 'invalid' | 'unavailable';
  expected: string | null;
  actual: string | null;
}
interface SourceCheck {
  path: string;
  paperId: string;
  sourceKey: string;
  materialKind: string;
  status: ReferenceStatus;
  textHash: HashCheck;
  fileVersionStatus: 'consistent-in-snapshot' | 'not-applicable' | 'pending-verification';
}
interface CitationCheck { path: string; paperId: string; sourceKey: string; quote: string; status: ReferenceStatus }
interface ExportValidation {
  shapeValid: boolean;
  snapshotValid: boolean;
  snapshotStatus: 'valid' | 'pending-verification';
  inputFingerprint: HashCheck;
  hashAlgorithm: 'SHA-256';
  originalFilesChecked: false;
  referenceConsistency: {
    status: 'consistent' | 'pending-verification';
    issues: ValidationIssue[];
    sources: SourceCheck[];
    citations: CitationCheck[];
  };
  semanticVerified: false;
  currentProjectChecked: false;
  note: string;
}
interface PreparedReport { snapshot: AnalysisReport; validation: ExportValidation }

const asRecord = (value: unknown): RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as RecordValue : {};
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const asString = (value: unknown): string => typeof value === 'string' ? value : '';
const stringList = (value: unknown): string[] => asArray(value).filter((item): item is string => typeof item === 'string');
const has = (value: RecordValue, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

function freezeSnapshot(value: unknown): void {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
}

function citationKind(report: AnalysisReport, value: unknown): 'fulltext' | 'abstract' | 'invalid' {
  try {
    const status = reportCitationStatus(report, value as AnalysisCitation);
    return status === 'fulltext' || status === 'abstract' ? status : 'invalid';
  } catch { return 'invalid'; }
}

const SHA256_FORMAT = /^[a-f0-9]{64}$/;

async function checkTextHash(text: string, expectedValue: unknown): Promise<HashCheck> {
  const expected = typeof expectedValue === 'string' ? expectedValue : null;
  if (!expected || !SHA256_FORMAT.test(expected)) return { status: 'invalid', expected, actual: null };
  if (!globalThis.crypto?.subtle) return { status: 'unavailable', expected, actual: null };
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(text));
    const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return { status: actual === expected ? 'verified' : 'mismatch', expected, actual };
  } catch { return { status: 'unavailable', expected, actual: null }; }
}

/** Never read a project, storage, document cache, or model while exporting. */
async function prepareReport(report: AnalysisReport): Promise<PreparedReport> {
  // Detach before validation, and retain every JSON field, including future snapshot fields.
  const serialized = JSON.stringify(report);
  if (serialized === undefined) throw new TypeError('报告快照必须是可序列化的 JSON 对象。');
  const snapshot = JSON.parse(serialized) as AnalysisReport;
  freezeSnapshot(snapshot);
  let shapeValid = false;
  try { shapeValid = validateReportSnapshot(snapshot) === true; } catch { /* Export with a visible warning. */ }
  const root = asRecord(snapshot);
  const issues: ValidationIssue[] = [];
  const sources: SourceCheck[] = [];
  const citations: CitationCheck[] = [];
  const issue = (code: string, path: string, message: string) => { issues.push({ code, path, message }); };
  if (!shapeValid) issue('snapshot-invalid', 'snapshot', '报告快照未通过结构与原文归属校验，待核验。');
  const inputFingerprint = await checkTextHash(JSON.stringify({ version: 1, projectId: root.projectId,
    projectName: root.projectName, focus: root.focus, paperIds: root.paperIds, papers: root.papers }), root.inputFingerprint);
  if (inputFingerprint.status !== 'verified') issue('input-fingerprint', 'inputFingerprint', '输入快照指纹未通过 SHA-256 重算校验，待核验。');
  const sourceHashChecks = new Map<string, HashCheck>();
  await Promise.all(asArray(root.papers).map(async (rawPaper, paperIndex) => {
    const paper = asRecord(rawPaper);
    await Promise.all(asArray(paper.sources).map(async (rawSource, sourceIndex) => {
      const source = asRecord(rawSource);
      const path = `papers[${paperIndex}].sources[${sourceIndex}]`;
      sourceHashChecks.set(path, await checkTextHash(asString(source.text), source.textHash));
    }));
  }));
  if (root.version !== 1) issue('report-version', 'version', '报告版本不受支持，待核验。');
  const paperIds = stringList(root.paperIds);
  const selected = new Set(paperIds);
  const papers = asArray(root.papers).map(asRecord);
  if (paperIds.length !== asArray(root.paperIds).length || selected.size !== paperIds.length) {
    issue('paper-selection', 'paperIds', '论文选择包含无效编号或重复编号，待核验。');
  }
  const paperCounts = new Map<string, number>();
  for (const paper of papers) {
    const id = asString(paper.paperId);
    paperCounts.set(id, (paperCounts.get(id) ?? 0) + 1);
  }
  if (papers.length !== paperIds.length || paperIds.some(id => paperCounts.get(id) !== 1)
    || papers.some(paper => !selected.has(asString(paper.paperId)))) {
    issue('paper-ownership', 'papers', '文献快照与所选论文编号不一致，待核验。');
  }
  const ownedSources = new Map<string, RecordValue[]>();
  const sourceId = (paperId: string, sourceKey: string) => JSON.stringify([paperId, sourceKey]);
  for (const paper of papers) {
    for (const raw of asArray(paper.sources)) {
      const source = asRecord(raw);
      const key = sourceId(asString(paper.paperId), asString(source.key));
      ownedSources.set(key, [...(ownedSources.get(key) ?? []), source]);
    }
  }
  papers.forEach((paper, paperIndex) => {
    asArray(paper.sources).forEach((raw, sourceIndex) => {
      const source = asRecord(raw);
      const paperId = asString(paper.paperId);
      const sourceKey = asString(source.key);
      const path = `papers[${paperIndex}].sources[${sourceIndex}]`;
      const kind = citationKind(snapshot, { paperId, sourceKey, quote: asString(source.text).slice(0, 1600) });
      const owned = !!paperId && !!sourceKey && selected.has(paperId) && source.paperId === paperId
        && paperCounts.get(paperId) === 1 && ownedSources.get(sourceId(paperId, sourceKey))?.length === 1;
      const textHash = sourceHashChecks.get(path)!;
      const fileVersionStatus = source.kind === 'abstract' ? 'not-applicable' as const
        : SHA256_FORMAT.test(asString(source.fileHash)) && source.fileHash === paper.fileHash
          ? 'consistent-in-snapshot' as const : 'pending-verification' as const;
      const valid = owned && fileVersionStatus !== 'pending-verification' && textHash.status === 'verified'
        && !!asString(source.text).trim() && kind !== 'invalid' && kind === source.kind;
      if (!valid) issue('source-reference', path, '材料归属、来源键、内容哈希或文件版本未通过校验，待核验。');
      if (textHash.status !== 'verified') issue('source-text-hash', `${path}.textHash`, '来源文本的 SHA-256 重算未通过，待核验。');
      sources.push({ path, paperId, sourceKey, materialKind: asString(source.kind), textHash, fileVersionStatus,
        status: shapeValid && inputFingerprint.status === 'verified' && valid ? kind as 'fulltext' | 'abstract' : 'pending-verification' });
    });
  });
  const checkCitation = (value: unknown, path: string, allowed: Set<string>) => {
    const citation = asRecord(value);
    const paperId = asString(citation.paperId);
    const sourceKey = asString(citation.sourceKey);
    const quote = asString(citation.quote);
    const matches = ownedSources.get(sourceId(paperId, sourceKey)) ?? [];
    const source = matches[0];
    const kind = citationKind(snapshot, value);
    const sourceCheck = sources.find(item => item.paperId === paperId && item.sourceKey === sourceKey);
    const valid = !!paperId && selected.has(paperId) && allowed.has(paperId) && matches.length === 1
      && source?.paperId === paperId && !!quote.trim() && kind !== 'invalid'
      && (sourceCheck?.status === 'fulltext' || sourceCheck?.status === 'abstract');
    if (!valid) issue('citation-reference', path, '引用的论文归属、来源版本或原文摘录不一致，待核验。');
    citations.push({ path, paperId, sourceKey, quote, status: valid ? kind as 'fulltext' | 'abstract' : 'pending-verification' });
  };
  const dimensionKeys = asArray(root.dimensions).map(item => asString(asRecord(item).key));
  if (dimensionKeys.length !== 6 || dimensionKeys.some(key => !key) || new Set(dimensionKeys).size !== 6) {
    issue('dimensions', 'dimensions', '六维分析定义缺失或重复，待核验。');
  }
  const matrix = asArray(root.matrix).map(asRecord);
  const rowIds = matrix.map(row => asString(row.paperId));
  if (matrix.length !== paperIds.length || new Set(rowIds).size !== rowIds.length || rowIds.some(id => !selected.has(id))) {
    issue('matrix-ownership', 'matrix', '分析矩阵与所选论文不一致，待核验。');
  }
  matrix.forEach((row, rowIndex) => {
    const cells = asRecord(row.cells);
    for (const key of dimensionKeys) {
      if (!has(cells, key)) issue('matrix-cell', `matrix[${rowIndex}].cells.${key}`, '分析维度缺失，待核验。');
    }
    for (const [key, raw] of Object.entries(cells)) {
      const cell = asRecord(raw);
      const path = `matrix[${rowIndex}].cells.${key}`;
      if (!dimensionKeys.includes(key)) issue('matrix-dimension', path, '分析引用了未定义的维度，待核验。');
      asArray(cell.citations).forEach((citation, index) => checkCitation(citation, `${path}.citations[${index}]`, new Set([asString(row.paperId)])));
    }
  });
  asArray(root.insights).forEach((raw, insightIndex) => {
    const insight = asRecord(raw);
    const path = `insights[${insightIndex}]`;
    const ids = stringList(insight.paperIds);
    const allowed = new Set(ids);
    if (ids.length !== asArray(insight.paperIds).length || allowed.size !== ids.length || ids.some(id => !selected.has(id))) {
      issue('insight-ownership', `${path}.paperIds`, '跨论文分析包含范围外或重复论文，待核验。');
    }
    asArray(insight.citations).forEach((citation, index) => checkCitation(citation, `${path}.citations[${index}]`, allowed));
  });
  const snapshotValid = shapeValid && inputFingerprint.status === 'verified'
    && sources.every(source => source.status !== 'pending-verification') && issues.length === 0;
  const referenceConsistency = { status: snapshotValid ? 'consistent' as const : 'pending-verification' as const,
    issues, sources, citations };
  return { snapshot, validation: { shapeValid, snapshotValid, snapshotStatus: snapshotValid ? 'valid' : 'pending-verification',
    inputFingerprint, hashAlgorithm: 'SHA-256', originalFilesChecked: false,
    referenceConsistency, semanticVerified: false, currentProjectChecked: false,
    note: '校验范围为报告内的结构、来源归属、原文摘录、文本 SHA-256 与输入快照指纹。文件哈希仅比较快照记录，未读取或重算原始文件，未读取当前课题或资料库，未验证分析语义；所有结论仍待人工复核。' } };
}

const FIELD_LABELS: Record<string, string> = {
  id: '编号', projectId: '课题编号', projectName: '课题名称', focus: '研究方向', generatedAt: '生成时间', version: '报告版本', paperIds: '所选论文编号',
  usedTokens: '输入 token 估算', semanticVerified: '语义已核验', sampled: '材料已抽样或截断',
  mode: '生成模式', inputFingerprint: '输入快照指纹', comparabilityNote: '可比性说明', note: '报告说明',
  title: '题名', titleOriginal: '原文题名', authors: '作者', year: '年份', venue: '期刊或会议', doi: 'DOI',
  source: '元数据来源', sourceUrl: '来源链接', publicationDate: '发表日期', workType: '文献类型',
  metadataStatus: '元数据状态快照', metadataCheck: '元数据核验记录快照', verificationNote: '元数据核验备注',
  journalIndexes: '收录索引快照', journalQuartiles: '期刊分区快照', issn: 'ISSN', issnL: 'ISSN-L',
  fileHash: '文件版本哈希', textHash: '文本哈希', materialStatus: '材料范围', materialNote: '材料范围说明',
  fullTextStatus: '全文状态快照', materialVersion: '材料版本', truncated: '截断情况', pageCount: '页数',
  citationCount: '被引次数快照', citationCountDate: '被引数据日期', retrievedAt: '检索时间',
  key: '来源键', paperId: '所属论文', kind: '材料类型', page: '页码', paragraph: '段落',
};

function display(value: unknown, fallback = '未记录'): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : fallback;
  if (Array.isArray(value)) return value.length ? value.map(item => display(item)).join('\n') : fallback;
  const entries = Object.entries(asRecord(value));
  return entries.length ? entries.map(([key, item]) => `${FIELD_LABELS[key] ?? key} = ${display(item)}`).join('\n') : fallback;
}

function metadataRows(value: RecordValue, omitted: Set<string>): string[][] {
  return Object.entries(value).filter(([key]) => !omitted.has(key)).map(([key, item]) => [FIELD_LABELS[key] ?? key, display(item)]);
}

function statusLabel(status: ReferenceStatus | undefined): string {
  return status === 'fulltext' ? '全文原文已定位 · 语义待人工复核'
    : status === 'abstract' ? '仅摘要原文已定位 · 语义待人工复核' : '待核验 · 原文归属、版本或摘录尚未通过校验';
}

function citationText(raw: unknown, path: string, prepared: PreparedReport): string {
  const citation = asRecord(raw);
  const check = prepared.validation.referenceConsistency.citations.find(item => item.path === path);
  const paper = asArray(asRecord(prepared.snapshot).papers).map(asRecord).find(item => item.paperId === citation.paperId);
  const source = asArray(paper?.sources).map(asRecord).find(item => item.key === citation.sourceKey);
  const location = source?.kind === 'abstract' ? `摘要段落 ${display(source.paragraph)}` : `第 ${display(source?.page)} 页`;
  return `${display(citation.paperId)} / ${display(citation.sourceKey)} · ${location}\n${statusLabel(check?.status)}\n「${display(citation.quote, '未提供摘录')}」`;
}

function citationsText(value: unknown, path: string, prepared: PreparedReport): string {
  const items = asArray(value);
  return items.length ? items.map((item, index) => citationText(item, `${path}[${index}]`, prepared)).join('\n\n')
    : '未提供原文引用 · 待补证及人工复核';
}

function citationLocationText(citation: RecordValue, path: string, prepared: PreparedReport): string {
  const check = prepared.validation.referenceConsistency.citations.find(item => item.path === path);
  const paper = asArray(asRecord(prepared.snapshot).papers).map(asRecord).find(item => item.paperId === citation.paperId);
  const source = asArray(paper?.sources).map(asRecord).find(item => item.key === citation.sourceKey);
  const location = source?.kind === 'abstract' ? `摘要段落 ${display(source.paragraph)}` : `第 ${display(source?.page)} 页`;
  const materialKind = source?.kind === 'abstract' ? '数据库摘要' : '全文段落';
  return `${display(citation.paperId)} / ${display(citation.sourceKey)} · ${materialKind} · ${location}\n${statusLabel(check?.status)}`;
}

const EMPTY_CELL_TEXTS = new Set(['未报告', '待补证', '已发送片段中未定位', '无可用材料', '']);

function cellStatusText(cell: RecordValue, path: string, prepared: PreparedReport): string {
  const text = asString(cell.text).trim();
  const citations = asArray(cell.citations).map(asRecord);
  if (!citations.length || EMPTY_CELL_TEXTS.has(text)) return '证据不足，需人工核对原文';
  const statuses = citations.map((_, index) => prepared.validation.referenceConsistency.citations
    .find(item => item.path === `${path}.citations[${index}]`)?.status);
  if (statuses.some(status => status === undefined || status === 'pending-verification')) return statusLabel('pending-verification');
  if (statuses.every(status => status === 'fulltext')) return statusLabel('fulltext');
  if (statuses.every(status => status === 'abstract')) return statusLabel('abstract');
  return '全文与摘要原文均已定位 · 语义待人工复核';
}

function reportDocument(prepared: PreparedReport): string {
  const { snapshot, validation } = prepared;
  const root = asRecord(snapshot);
  const papers = asArray(root.papers).map(asRecord);
  const dimensions = asArray(root.dimensions).map(asRecord);
  const matrix = asArray(root.matrix).map(asRecord);
  const insights = asArray(root.insights).map(asRecord);
  const fulltextCount = papers.filter(paper => asString(paper.materialStatus) === 'fulltext').length;
  const abstractCount = papers.filter(paper => asString(paper.materialStatus) === 'abstract').length;
  const unavailableCount = papers.filter(paper => asString(paper.materialStatus) === 'unavailable').length;
  const pieces = [paragraph('ResearchTrace 文献分析报告', 'Title'),
    paragraph('本文件保存生成时的报告快照。来源定位不代表分析语义已核验，所有结论均待人工复核。'),
    paragraph('报告摘要与范围', 'Heading1'),
    paragraph(`本快照包含 ${papers.length} 篇文献及六个分析维度。以下内容仅整理报告快照中已有的结论、引句与来源信息，不重新分析、不补查当前文献库。`),
    paragraph(`分析维度：${dimensions.map(dimension => display(dimension.label, display(dimension.key))).join('、')}。`),
    paragraph(`材料范围：全文 ${fulltextCount} 篇、仅摘要 ${abstractCount} 篇、无可用材料 ${unavailableCount} 篇。`),
    paragraph('报告信息与核验范围', 'Heading1'),
    table(['字段', '快照内容'], metadataRows(root, new Set(['papers', 'matrix', 'dimensions', 'insights'])), [2600, 11358]),
    table(['核验项目', '检查结果'], [
      ['快照结构与版本', validation.snapshotValid ? '通过报告快照校验' : '待核验'],
      ['报告内部引用一致性', validation.referenceConsistency.status === 'consistent' ? '通过报告内部一致性检查' : '待核验'],
      ['分析语义', '待人工复核 · semanticVerified = false'],
      ['当前项目及原始文件版本', '未检查 · 仅使用本报告快照'],
      ['导出截断', '导出未截断快照内容。材料采集阶段的截断信息以各文献快照记录为准；未提供时为未记录。'],
      ['核验说明', validation.note],
    ], [2600, 11358])];
  if (validation.referenceConsistency.issues.length) {
    pieces.push(paragraph('待核验事项', 'Heading2'), table(['位置', '说明'], validation.referenceConsistency.issues
      .map(issue => [issue.path, issue.message]), [4300, 9658]));
  }
  pieces.push(paragraph('六维分析汇总', 'Heading1'));
  const summaryHeaders = ['论文', ...dimensions.map(dimension => display(dimension.label, display(dimension.key)))];
  const summaryWidths = summaryHeaders.map((_, index) => index === 0 ? 1958 : Math.floor(12000 / Math.max(dimensions.length, 1)));
  summaryWidths[summaryWidths.length - 1] += PAGE_CONTENT_WIDTH - summaryWidths.reduce((total, width) => total + width, 0);
  pieces.push(table(summaryHeaders, matrix.map((row, rowIndex) => {
    const paper = papers.find(item => item.paperId === row.paperId);
    return [display(paper?.title, display(row.paperId)), ...dimensions.map(dimension => {
      const key = asString(dimension.key);
      const cell = asRecord(asRecord(row.cells)[key]);
      return `${display(cell.text, '未报告')}\n状态：${cellStatusText(cell, `matrix[${rowIndex}].cells.${key}`, prepared)}`;
    })];
  }), summaryWidths));
  pieces.push(paragraph('逐篇文献与证据', 'Heading1'));
  papers.forEach((paper, paperIndex) => {
    pieces.push(paragraph(`${paperIndex + 1}. ${display(paper.title, display(paper.paperId))}`, 'Heading2'));
    const rows = metadataRows(paper, new Set(['sources']));
    for (const key of ['titleOriginal', 'authors', 'year', 'venue', 'doi', 'source', 'sourceUrl', 'metadataStatus', 'metadataCheck',
      'journalIndexes', 'journalQuartiles', 'issn', 'issnL', 'publicationDate', 'workType', 'citationCount', 'citationCountDate']) {
      if (!has(paper, key)) rows.push([FIELD_LABELS[key] ?? key, '未记录']);
    }
    rows.push(['材料抽样与截断说明', paper.sampled === true ? '已抽样或截断，仅覆盖快照列出的材料。'
      : paper.sampled === false ? '材料快照未标记抽样或截断；全文覆盖范围仍以已列出的来源为准。' : '未记录；不推定材料完整。']);
    if (!has(paper, 'fileHash')) rows.push(['文件版本哈希', '未记录；原始文件版本待核验']);
    pieces.push(table(['文献与材料字段', '快照内容'], rows, [2600, 11358]));
    const rowIndex = matrix.findIndex(row => row.paperId === paper.paperId);
    const row = matrix[rowIndex];
    dimensions.forEach(dimension => {
      const key = asString(dimension.key);
      const cell = asRecord(asRecord(row?.cells)[key]);
      const path = `matrix[${rowIndex}].cells.${key}`;
      const citations = asArray(cell.citations).map(asRecord);
      pieces.push(paragraph(display(dimension.label, key), 'Heading2'));
      pieces.push(paragraph(`整理结果：${display(cell.text, '未报告')}`));
      pieces.push(paragraph('证据定位：' + (citations.length
        ? citations.map((citation, index) => citationLocationText(citation, `${path}.citations[${index}]`, prepared)).join('\n')
        : '未提供原文引用 · 待补证')));
      pieces.push(paragraph(`状态：${cellStatusText(cell, path, prepared)}`));
      pieces.push(paragraph('引句：' + (citations.length
        ? citations.map(citation => `「${display(citation.quote, '未提供摘录')}」`).join('\n')
        : '未提供原文引用 · 待补证及人工复核')));
    });
    const sourceList = asArray(paper.sources).map(asRecord);
    if (!sourceList.length) pieces.push(paragraph('该文献快照未提供原文材料，分析内容待补证。'));
    sourceList.forEach((source, sourceIndex) => {
      const path = `papers[${paperIndex}].sources[${sourceIndex}]`;
      const check = validation.referenceConsistency.sources.find(item => item.path === path);
      pieces.push(paragraph(`材料 ${display(source.key)}`, 'Heading2'));
      pieces.push(table(['材料字段', '材料快照'], [
        ...metadataRows(source, new Set(['text'])), ['原文定位检查', statusLabel(check?.status)],
      ], [2600, 11358]));
      pieces.push(paragraph('材料原文快照', 'Heading2'), paragraph(display(source.text, '未提供原文')));
    });
  });
  pieces.push(paragraph('跨论文观察', 'Heading1'), paragraph(display(root.comparabilityNote, '可比性尚待核对。')));
  const kinds: Record<string, string> = { commonality: '共同主题', difference: '方法差异', check: '待验证问题' };
  if (insights.length) pieces.push(table(['类型与编号', '跨论文分析 · 语义待复核', '论文范围', '证据与定位检查'], insights.map((insight, index) => [
    `${kinds[asString(insight.kind)] ?? display(insight.kind)}\n${display(insight.id)}`,
    display(insight.statement, '未提供分析内容'), display(insight.paperIds),
    citationsText(insight.citations, `insights[${index}].citations`, prepared),
  ]), [2000, 4200, 2000, 5758]));
  else pieces.push(paragraph('快照未提供跨论文分析。'));
  pieces.push(paragraph('使用与复核说明', 'Heading1'), paragraph(display(root.note, validation.note)), paragraph(validation.note));
  return `${XML_HEADER}<w:document xmlns:w="${WORD_NS}" xmlns:r="${OFFICE_RELS_NS}"><w:body>${pieces.join('')}<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
}

/** Return a standalone, dependency-free OOXML Word package. No input is mutated. */
export async function reportDocx(report: AnalysisReport): Promise<Uint8Array> {
  const prepared = await prepareReport(report);
  return zipStore([
    ['[Content_Types].xml', `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`],
    ['_rels/.rels', `${XML_HEADER}<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${OFFICE_RELS_NS}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', reportDocument(prepared)],
    ['word/styles.xml', documentStyles()],
    ['word/_rels/document.xml.rels', `${XML_HEADER}<Relationships xmlns="${RELS_NS}"><Relationship Id="rIdStyles" Type="${OFFICE_RELS_NS}/styles" Target="styles.xml"/></Relationships>`],
  ]);
}

/** Include the entire detached snapshot plus explicit, snapshot-scoped check results. */
export async function reportJson(report: AnalysisReport): Promise<string> {
  const prepared = await prepareReport(report);
  return `${JSON.stringify({ format: 'researchtrace-analysis-report-v1', snapshot: prepared.snapshot, validation: prepared.validation }, null, 2)}\n`;
}

function exportFilename(report: AnalysisReport, extension: 'docx' | 'json'): string {
  const stem = cleanXmlText(asString(asRecord(report).id)).replace(/[\\/:*?"<>|]/g, '-').replace(/[.\s]+$/g, '').slice(0, 80)
    .replace(/[.\s]+$/g, '') || 'report';
  return `ResearchTrace-${stem}.${extension}`;
}

function download(name: string, blob: Blob): void {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function'
    || typeof URL.createObjectURL !== 'function' || typeof URL.revokeObjectURL !== 'function') {
    throw new Error('报告下载需要支持 Blob 下载的浏览器环境。');
  }
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
  } finally {
    try { link.remove(); }
    finally { globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
}

export async function exportReportWord(report: AnalysisReport): Promise<void> {
  const name = exportFilename(report, 'docx');
  const bytes = await reportDocx(report);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  download(name, new Blob([buffer], { type: DOCX_MIME }));
}

export async function exportReportJson(report: AnalysisReport): Promise<void> {
  const name = exportFilename(report, 'json');
  const contents = await reportJson(report);
  download(name, new Blob([contents], { type: 'application/json;charset=utf-8' }));
}
