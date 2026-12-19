import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpenText, BrainCircuit, Check, ChevronLeft, ChevronRight, FileSearch, FileText,
  Highlighter, LoaderCircle, MessageCircleQuestion, NotebookPen, Search, Send, Sparkles,
  X, XCircle,
} from 'lucide-react';
import type { Paper } from '../types';
import { readPaperDocument, type LocalPaperDocument } from '../lib/research-db';
import { askPaperQuestion, type ReaderQaTurn } from '../lib/reader-qa';
import {
  annotationsHaveSameAnchor, appendReaderAnnotation, appendReaderNote, buildStableParagraphs, createReaderAnchor, explainAnchoredSelection,
  generateAiAnchorSuggestions, generateReaderCard, localKeywordSuggestions, mergeReaderNoteDraft, readerCardFieldLabel,
  readerFileVersionStatus, READER_CARD_FIELDS, searchCurrentPaper, validateReaderAnchor,
  type ReaderAnchor, type ReaderAnnotation, type ReaderAnnotationCategory, type ReaderCard,
  type ReaderParagraph, type ReaderSearchResult, type ReaderToolSuggestion,
} from '../lib/reader-tools';
import { PdfCanvasViewer } from './PdfCanvasViewer';
import './ReadingWorkspace.css';

interface PDFReaderDialogProps {
  paper: Paper;
  initialPage?: number;
  onClose: () => void;
  onAddNote: (page: number, excerpt: string) => Promise<void>;
  projectFocus?: string;
  onUpdatePaper?: (changes: Partial<Paper>) => Promise<void>;
  onSearchLiterature?: (query: string) => void;
}

type ReaderTab = 'overview' | 'annotations' | 'notes' | 'qa';
type ReaderMode = 'compare' | 'text';
type ReaderPaper = Paper & { annotations?: ReaderAnnotation[]; readingCard?: ReaderCard; notes?: string };
type SelectionContext = { anchor: ReaderAnchor; paragraph: ReaderParagraph };
type JumpTarget = { anchor: ReaderAnchor; sequence: number };

const CATEGORY_OPTIONS: Array<{ value: ReaderAnnotationCategory; label: string }> = [
  { value: 'background', label: '研究背景' }, { value: 'goal', label: '研究目标' },
  { value: 'question', label: '研究问题' }, { value: 'innovation', label: '创新点' },
  { value: 'method', label: '研究方法' }, { value: 'experiment', label: '实验设计' },
  { value: 'dataset_metrics', label: '数据集与指标' }, { value: 'results', label: '主要结果' },
  { value: 'limitations', label: '研究局限' }, { value: 'reproduction', label: '复现要点' },
  { value: 'relevance', label: '与课题相关性' }, { value: 'other', label: '其他' },
];

function localId(prefix: string): string {
  return `${prefix}_${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(16).slice(2)}`}`;
}

function annotationSourceLabel(source: ReaderAnnotation['source']): string {
  return source === 'manual' ? '手动' : source === 'local' ? '本地规则' : 'AI 建议';
}

function pageIndexFor(record: LocalPaperDocument | undefined, page: number): number {
  if (!record?.pages.length) return 0;
  const exact = record.pages.findIndex(item => item.page === page);
  return exact >= 0 ? exact : Math.min(Math.max(page - 1, 0), record.pages.length - 1);
}

function anchorIsSame(left: ReaderAnchor, right: ReaderAnchor): boolean {
  return left.paperId === right.paperId && left.fileHash === right.fileHash && left.page === right.page
    && left.paragraphId === right.paragraphId && left.start === right.start && left.end === right.end;
}

function renderParagraphText(
  paragraph: ReaderParagraph,
  annotations: ReaderAnnotation[],
  searchResults: ReaderSearchResult[],
  register: (id: string, element: HTMLParagraphElement | null) => void,
) {
  const ranges: Array<{ start: number; end: number; annotation?: ReaderAnnotation; search: boolean }> = [];
  for (const annotation of annotations) {
    if (annotation.anchor.paragraphId === paragraph.paragraphId) {
      ranges.push({ start: annotation.anchor.start, end: annotation.anchor.end, annotation, search: false });
    }
  }
  for (const result of searchResults) {
    if (result.anchor.paragraphId === paragraph.paragraphId) {
      ranges.push({ start: result.anchor.start, end: result.anchor.end, search: true });
    }
  }
  const boundaries = new Set<number>([0, paragraph.text.length]);
  for (const range of ranges) {
    boundaries.add(Math.min(Math.max(range.start, 0), paragraph.text.length));
    boundaries.add(Math.min(Math.max(range.end, 0), paragraph.text.length));
  }
  const sorted = [...boundaries].sort((a, b) => a - b);
  return (
    <p key={paragraph.paragraphId} data-paragraph-id={paragraph.paragraphId} ref={element => register(paragraph.paragraphId, element)}>
      {sorted.slice(0, -1).map((start, index) => {
        const end = sorted[index + 1];
        if (end <= start) return null;
        const active = ranges.filter(range => range.start < end && range.end > start);
        const annotation = active.find(range => range.annotation)?.annotation;
        const isSearch = active.some(range => range.search);
        if (!annotation && !isSearch) return <span key={`${start}-${end}`}>{paragraph.text.slice(start, end)}</span>;
        return <mark key={`${start}-${end}`} className={`reader-text-mark ${annotation ? 'has-annotation' : ''} ${isSearch ? 'is-search' : ''}`} title={annotation ? CATEGORY_OPTIONS.find(item => item.value === annotation.category)?.label ?? '批注' : '搜索匹配'}>
          {paragraph.text.slice(start, end)}
        </mark>;
      })}
    </p>
  );
}

export function PDFReaderDialog(props: PDFReaderDialogProps) {
  return <ReadingWorkspace key={`${props.paper.id}\u0000${props.paper.fileHash ?? ''}`} {...props} />;
}

function ReadingWorkspace({
  paper, initialPage, onClose, onAddNote, projectFocus = '', onUpdatePaper, onSearchLiterature,
}: PDFReaderDialogProps) {
  const readerPaper = paper as ReaderPaper;
  const scopeKey = `${paper.id}\u0000${paper.fileHash ?? ''}`;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const requestControllersRef = useRef(new Set<AbortController>());
  const qaControllerRef = useRef<AbortController>();
  const paragraphElementsRef = useRef(new Map<string, HTMLParagraphElement>());
  const jumpSequenceRef = useRef(0);

  const [record, setRecord] = useState<LocalPaperDocument>();
  const [pdfData, setPdfData] = useState<ArrayBuffer>();
  const [loading, setLoading] = useState(true);
  const [documentError, setDocumentError] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [mode, setMode] = useState<ReaderMode>('compare');
  const [activeTab, setActiveTab] = useState<ReaderTab>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ReaderSearchResult[]>([]);
  const [searchMessage, setSearchMessage] = useState('');
  const [selection, setSelection] = useState<SelectionContext>();
  const [annotationCategory, setAnnotationCategory] = useState<ReaderAnnotationCategory>('other');
  const [annotationComment, setAnnotationComment] = useState('');
  const [localAnnotations, setLocalAnnotations] = useState<ReaderAnnotation[]>();
  const [localCard, setLocalCard] = useState<ReaderCard>();
  const [editingComments, setEditingComments] = useState<Record<string, string>>({});
  const [editingCategories, setEditingCategories] = useState<Record<string, ReaderAnnotationCategory>>({});
  const [ignoredSuggestionIds, setIgnoredSuggestionIds] = useState<Set<string>>(new Set());
  const [aiSuggestions, setAiSuggestions] = useState<ReaderToolSuggestion[]>([]);
  const [suggestionBusy, setSuggestionBusy] = useState(false);
  const [cardBusy, setCardBusy] = useState(false);
  const [toolError, setToolError] = useState('');
  const [saveFeedback, setSaveFeedback] = useState('');
  const [selectedExplanation, setSelectedExplanation] = useState<{ anchor: ReaderAnchor; explanation: string }>();
  const [explainBusy, setExplainBusy] = useState(false);
  const [excerptBusy, setExcerptBusy] = useState(false);
  const [noteDraft, setNoteDraft] = useState(readerPaper.notes ?? '');
  const [localNotes, setLocalNotes] = useState(readerPaper.notes ?? '');
  const [noteBusy, setNoteBusy] = useState(false);
  const [qaQuestion, setQaQuestion] = useState('');
  const [qaTurns, setQaTurns] = useState<ReaderQaTurn[]>([]);
  const [asking, setAsking] = useState(false);
  const [qaError, setQaError] = useState('');
  const [qaSaveFeedback, setQaSaveFeedback] = useState('');
  const [jumpTarget, setJumpTarget] = useState<JumpTarget>();
  const [annotationSaveBusy, setAnnotationSaveBusy] = useState(false);
  const notesDraftRef = useRef(noteDraft);
  const savedNotesRef = useRef(localNotes);
  const noteSaveLockRef = useRef(false);
  notesDraftRef.current = noteDraft;

  const pages = record?.pages ?? [];
  const page = pages[pageIndex];
  const hasPdf = typeof Blob !== 'undefined' && record?.blob instanceof Blob;
  const fileVersionStatus = readerFileVersionStatus(paper.fileHash, record?.fileHash);
  const canTrustAnchors = !!record && fileVersionStatus === 'matched';
  const anchorValidationHash = canTrustAnchors ? paper.fileHash : undefined;
  const fileVersionNotice = !record ? '当前没有本地分页文档可核对。已保存批注仅保留为历史记录，不能定位或作为原文证据。'
    : fileVersionStatus === 'matched' ? ''
    : fileVersionStatus === 'missing' ? '论文记录和本地文档均未保存文件版本。可阅读和检索文本，但不能建立可信锚点、高亮或核验引文。'
      : '论文记录和本地文档的文件版本缺失或不一致，无法核对文件版本。可信锚点、高亮与引文定位已暂停，现有批注保留在历史记录中。';
  const paragraphs = useMemo(() => buildStableParagraphs(paper.id, pages, canTrustAnchors ? paper.fileHash : undefined), [paper.id, pages, paper.fileHash, canTrustAnchors]);
  const paragraphsById = useMemo(() => new Map(paragraphs.map(item => [item.paragraphId, item])), [paragraphs]);
  const rawAnnotations = localAnnotations ?? readerPaper.annotations ?? [];
  const validAnnotations = useMemo(() => canTrustAnchors ? rawAnnotations.filter(item => item && validateReaderAnchor(item.anchor, paragraphs, anchorValidationHash, paper.id)) : [], [rawAnnotations, paragraphs, anchorValidationHash, paper.id, canTrustAnchors]);
  const staleAnnotations = useMemo(() => rawAnnotations.filter(item => !validAnnotations.some(valid => valid.id === item.id)), [rawAnnotations, validAnnotations]);
  const card = (localCard ?? readerPaper.readingCard) as ReaderCard | undefined;
  const currentCard = canTrustAnchors && card && card.paperId === paper.id && card.fileHash === paper.fileHash ? card : undefined;
  useEffect(() => { setLocalAnnotations(undefined); }, [readerPaper.annotations]);
  useEffect(() => { setLocalCard(undefined); }, [readerPaper.readingCard]);
  useEffect(() => {
    const notes = readerPaper.notes ?? '';
    const merged = mergeReaderNoteDraft(savedNotesRef.current, notesDraftRef.current, notes);
    savedNotesRef.current = notes;
    notesDraftRef.current = merged;
    setLocalNotes(notes);
    setNoteDraft(merged);
  }, [readerPaper.notes]);
  const localSuggestions = useMemo(() => canTrustAnchors ? localKeywordSuggestions(paper.id, pages, projectFocus, paper.fileHash) : [], [paper.id, pages, projectFocus, paper.fileHash, canTrustAnchors]);
  const visibleSuggestions = useMemo(() => [...localSuggestions, ...aiSuggestions].filter((suggestion, index, all) => {
    if (ignoredSuggestionIds.has(suggestion.id)) return false;
    if (validAnnotations.some(annotation => annotationsHaveSameAnchor(annotation, { id: suggestion.id, anchor: suggestion.anchor, category: suggestion.category, comment: suggestion.comment, source: suggestion.source, status: 'accepted', createdAt: '' }))) return false;
    return all.findIndex(other => anchorIsSame(other.anchor, suggestion.anchor) && other.category === suggestion.category) === index;
  }), [localSuggestions, aiSuggestions, ignoredSuggestionIds, validAnnotations]);

  const navigateToAnchor = useCallback((anchor: ReaderAnchor) => {
    if (!canTrustAnchors) return;
    const livePages = record?.pages ?? [];
    const currentHash = paper.fileHash;
    const liveParagraphs = buildStableParagraphs(paper.id, livePages, currentHash);
    if (!validateReaderAnchor(anchor, liveParagraphs, currentHash, paper.id)) return;
    setMode('text');
    setPageIndex(pageIndexFor(record, anchor.page));
    setJumpTarget({ anchor, sequence: ++jumpSequenceRef.current });
  }, [paper.id, paper.fileHash, record, canTrustAnchors]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setDocumentError('');
    setRecord(undefined);
    setPdfData(undefined);
    setPageIndex(0);
    setSearchResults([]);
    setSelection(undefined);
    readPaperDocument(paper.id).then(async stored => {
      if (!live) return;
      if (!stored || (!stored.pages.length && !(stored.blob instanceof Blob))) {
        setDocumentError('没有找到可阅读的本地 PDF 或已保存的分页文本。');
        return;
      }
      if (paper.fileHash !== stored.fileHash) setDocumentError('当前论文与本地文档的文件版本信息不一致或不完整，批注和引文暂不能视为已核验。');
      setRecord(stored);
      if (stored.blob instanceof Blob) {
        const data = await stored.blob.arrayBuffer();
        if (live) setPdfData(data);
      } else {
        setMode('text');
      }
    }).catch((cause: unknown) => {
      if (live) setDocumentError(cause instanceof Error ? cause.message : '读取本地论文文本失败。');
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [paper.id, paper.fileHash]);

  useEffect(() => {
    requestControllersRef.current.forEach(controller => controller.abort());
    requestControllersRef.current.clear();
    qaControllerRef.current?.abort();
    setActiveTab('overview');
    setMode('compare');
    setSearchQuery('');
    setSearchResults([]);
    setSearchMessage('');
    setSelection(undefined);
    setLocalAnnotations(undefined);
    setLocalCard(undefined);
    setAiSuggestions([]);
    setIgnoredSuggestionIds(new Set());
    setSelectedExplanation(undefined);
    setQaTurns([]);
    setQaQuestion('');
    setQaError('');
    setToolError('');
    setSaveFeedback('');
  }, [scopeKey]);

  useEffect(() => {
    if (!record || !initialPage) return;
    setPageIndex(pageIndexFor(record, initialPage));
  }, [record, initialPage]);

  useEffect(() => {
    setSelection(undefined);
    setSelectedExplanation(undefined);
  }, [page?.page, mode]);

  useEffect(() => {
    if (!jumpTarget || mode !== 'text' || page?.page !== jumpTarget.anchor.page) return undefined;
    const frame = window.requestAnimationFrame(() => {
      paragraphElementsRef.current.get(jumpTarget.anchor.paragraphId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [jumpTarget, mode, page?.page]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => () => {
    requestControllersRef.current.forEach(controller => controller.abort());
    qaControllerRef.current?.abort();
  }, []);

  const runScoped = useCallback(async <T,>(operation: (signal: AbortSignal) => Promise<T>, commit: (result: T) => void) => {
    const startedInScope = scopeRef.current;
    const controller = new AbortController();
    requestControllersRef.current.add(controller);
    try {
      const result = await operation(controller.signal);
      controller.signal.throwIfAborted();
      if (scopeRef.current === startedInScope) commit(result);
    } catch (cause) {
      if (!controller.signal.aborted && scopeRef.current === startedInScope) {
        setToolError(cause instanceof Error ? cause.message : '阅读工具暂不可用，请重试。');
      }
    } finally {
      requestControllersRef.current.delete(controller);
    }
  }, []);

  const persistAnnotations = useCallback(async (next: ReaderAnnotation[]) => {
    setAnnotationSaveBusy(true);
    setSaveFeedback('');
    try {
      if (onUpdatePaper) await onUpdatePaper({ annotations: next } as Partial<Paper>);
      setLocalAnnotations(next);
      setSaveFeedback(onUpdatePaper ? '批注已保存' : '批注已在本次阅读中更新');
      return true;
    } catch (cause) {
      setSaveFeedback(cause instanceof Error ? cause.message : '批注保存失败。');
      return false;
    } finally { setAnnotationSaveBusy(false); }
  }, [onUpdatePaper]);

  const persistCard = useCallback(async (next: ReaderCard) => {
    setSaveFeedback('');
    try {
      if (onUpdatePaper) await onUpdatePaper({ readingCard: next } as Partial<Paper>);
      setLocalCard(next);
      setSaveFeedback(onUpdatePaper ? '精读卡已保存' : '精读卡已在本次阅读中更新');
    } catch (cause) {
      setSaveFeedback(cause instanceof Error ? cause.message : '精读卡保存失败。');
    }
  }, [onUpdatePaper]);

  const handleSearch = (queryOverride?: string) => {
    const query = queryOverride ?? searchQuery;
    setSearchQuery(query);
    const result = searchCurrentPaper(paper.id, pages, query, canTrustAnchors ? paper.fileHash : undefined);
    setSearchResults(result);
    setSearchMessage(result.length
      ? `${canTrustAnchors ? '找到' : '文件版本未核对，找到'} ${result.length} 处匹配`
      : query.trim().length < 2 ? '请输入至少 2 个字符' : '本篇分页文本中没有匹配内容');
    if (result[0] && canTrustAnchors) navigateToAnchor(result[0].anchor);
  };

  const captureSelection = () => {
    const selected = window.getSelection();
    if (!selected || selected.isCollapsed || !selected.rangeCount || !page) { setSelection(undefined); return; }
    const range = selected.getRangeAt(0);
    const asElement = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
    const startElement = asElement(range.startContainer)?.closest<HTMLElement>('[data-paragraph-id]');
    const endElement = asElement(range.endContainer)?.closest<HTMLElement>('[data-paragraph-id]');
    const paragraphId = startElement?.dataset.paragraphId;
    if (!startElement || startElement !== endElement || !paragraphId) { setSelection(undefined); return; }
    const paragraph = paragraphsById.get(paragraphId);
    const quote = selected.toString();
    if (!paragraph || !quote.trim() || quote.length > 1200) { setSelection(undefined); return; }
    try {
      const prefixRange = document.createRange();
      prefixRange.selectNodeContents(startElement);
      prefixRange.setEnd(range.startContainer, range.startOffset);
      const start = prefixRange.toString().length;
      const end = start + quote.length;
      if (paragraph.text.slice(start, end) !== quote) { setSelection(undefined); return; }
      const anchor: ReaderAnchor = {
        paperId: paper.id, ...(canTrustAnchors && paper.fileHash ? { fileHash: paper.fileHash } : {}),
        page: paragraph.page, paragraphId, start, end, quote, textHash: paragraph.textHash,
      };
      setSelection({ anchor, paragraph });
      setAnnotationComment('');
    } catch { setSelection(undefined); }
  };

  const saveManualAnnotation = async () => {
    if (!selection || !annotationComment.trim()) return;
    if (!canTrustAnchors) {
      setSaveFeedback('文件版本信息不完整或不一致，当前选文不能创建可信锚点批注。');
      return;
    }
    const annotation: ReaderAnnotation = {
      id: localId('annotation'), anchor: selection.anchor, category: annotationCategory,
      comment: annotationComment.trim().slice(0, 1200), source: 'manual', status: 'accepted', createdAt: new Date().toISOString(),
    };
    const next = appendReaderAnnotation(rawAnnotations, annotation);
    if (next === rawAnnotations) {
      setSaveFeedback('这段原文已有同类别批注，已保留原批注。');
      return;
    }
    if (await persistAnnotations(next)) {
      setSelection(undefined);
      setActiveTab('annotations');
    }
  };

  const addSuggestion = async (suggestion: ReaderToolSuggestion) => {
    if (!canTrustAnchors || !validateReaderAnchor(suggestion.anchor, paragraphs, anchorValidationHash, paper.id)) {
      setSaveFeedback('文件版本或建议锚点无法核对，未保存批注。');
      return;
    }
    const annotation: ReaderAnnotation = {
      id: localId('annotation'), anchor: suggestion.anchor, category: suggestion.category,
      comment: suggestion.comment, source: suggestion.source, status: 'accepted', createdAt: new Date().toISOString(),
    };
    if (rawAnnotations.some(existing => annotationsHaveSameAnchor(existing, annotation))) {
      setIgnoredSuggestionIds(current => new Set([...current, suggestion.id]));
      return;
    }
    const next = [...rawAnnotations, annotation];
    if (await persistAnnotations(next)) setIgnoredSuggestionIds(current => new Set([...current, suggestion.id]));
  };

  const updateAnnotation = async (item: ReaderAnnotation) => {
    const next = rawAnnotations.map(annotation => annotation.id === item.id ? {
      ...annotation,
      comment: (editingComments[item.id] ?? annotation.comment).trim().slice(0, 1200),
      category: editingCategories[item.id] ?? annotation.category as ReaderAnnotationCategory,
      updatedAt: new Date().toISOString(),
    } : annotation);
    await persistAnnotations(next);
  };

  const deleteAnnotation = async (id: string) => {
    await persistAnnotations(rawAnnotations.filter(item => item.id !== id));
  };

  const ignoreSuggestion = (id: string) => setIgnoredSuggestionIds(current => new Set([...current, id]));

  const explainSelection = () => {
    if (!selection) return;
    if (!canTrustAnchors) { setToolError('文件版本信息不完整或不一致，当前选文不能生成可信解释引用。'); return; }
    setToolError('');
    setExplainBusy(true);
    void runScoped(signal => explainAnchoredSelection(paper, selection.paragraph.text, selection.anchor, signal), explanation => {
      setSelectedExplanation({ anchor: selection.anchor, explanation });
      setActiveTab('annotations');
    }).finally(() => setExplainBusy(false));
  };

  const generateSuggestions = () => {
    if (!canTrustAnchors) { setToolError('文件版本信息不完整或不一致，无法生成可信原文锚点建议。'); return; }
    setToolError('');
    setSuggestionBusy(true);
    void runScoped(signal => generateAiAnchorSuggestions(paper, pages, paper.fileHash, signal), result => {
      setAiSuggestions(result);
      if (!result.length) setToolError('模型建议没有通过逐字原文锚点核验。');
    }).finally(() => setSuggestionBusy(false));
  };

  const createCard = () => {
    if (!canTrustAnchors) { setToolError('文件版本信息不完整或不一致，无法生成带可信引文的精读卡。'); return; }
    setToolError('');
    setCardBusy(true);
    void runScoped(signal => generateReaderCard(paper, pages, paper.fileHash, projectFocus, signal), result => {
      void persistCard(result);
      setActiveTab('overview');
    }).finally(() => setCardBusy(false));
  };

  const saveSelectionExcerpt = async () => {
    if (!selection || excerptBusy) return;
    if (!canTrustAnchors) { setSaveFeedback('文件版本信息不完整或不一致，当前选文未作为可信引文保存。'); return; }
    setExcerptBusy(true);
    setSaveFeedback('');
    try {
      await onAddNote(selection.anchor.page, selection.anchor.quote.slice(0, 1000));
      setSaveFeedback('已加入个人笔记');
    } catch (cause) {
      setSaveFeedback(cause instanceof Error ? cause.message : '笔记保存失败，请重试。');
    } finally { setExcerptBusy(false); }
  };

  const persistNotes = async (nextNotes: string, successMessage: string) => {
    if (noteSaveLockRef.current) return false;
    noteSaveLockRef.current = true;
    setNoteBusy(true);
    setSaveFeedback('');
    const draftAtSave = notesDraftRef.current;
    try {
      if (!onUpdatePaper) throw new Error('当前界面未提供笔记持久化回调。');
      await onUpdatePaper({ notes: nextNotes } as Partial<Paper>);
      const latestDraft = notesDraftRef.current;
      const merged = latestDraft === draftAtSave || latestDraft === nextNotes
        ? nextNotes
        : mergeReaderNoteDraft(draftAtSave, latestDraft, nextNotes);
      savedNotesRef.current = nextNotes;
      notesDraftRef.current = merged;
      setLocalNotes(nextNotes);
      setNoteDraft(merged);
      setSaveFeedback(successMessage);
      return true;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '笔记保存失败，请重试。';
      setSaveFeedback(message);
      return false;
    } finally {
      noteSaveLockRef.current = false;
      setNoteBusy(false);
    }
  };

  const saveAllNotes = async () => {
    await persistNotes(notesDraftRef.current, '全部笔记已保存');
  };

  const saveNoteAddition = async (addition: string, successMessage: string) => {
    return persistNotes(appendReaderNote(notesDraftRef.current, addition), successMessage);
  };

  const cardNoteText = () => {
    if (!currentCard) return '';
    const lines = READER_CARD_FIELDS.map(field => {
      const citation = canTrustAnchors ? currentCard.evidence?.find(item => item.field === field
        && validateReaderAnchor(item.anchor, paragraphs, anchorValidationHash, paper.id)) : undefined;
      const label = readerCardFieldLabel(field);
      const value = citation ? currentCard[field] || '未报告' : '未报告';
      return `${label}：${value}${citation ? `（第 ${citation.anchor.page} 页原文：${citation.anchor.quote}）` : ''}`;
    });
    return `论文精读卡\n题名：${paper.title}\n${lines.join('\n')}\n说明：AI 整理内容与引文位置仍需人工核对。`;
  };

  const saveCardToNotes = async () => {
    const content = cardNoteText();
    if (content) await saveNoteAddition(content, '精读卡已保存到笔记');
  };

  const saveExplanationToNotes = async () => {
    if (!selectedExplanation) return;
    const content = `AI 解释\n题名：${paper.title}\n原文位置：第 ${selectedExplanation.anchor.page} 页\n原文：${selectedExplanation.anchor.quote}\n解释：${selectedExplanation.explanation}\n说明：AI 解释仅供参考，语义仍需结合原文核对。`;
    await saveNoteAddition(content, 'AI 解释已保存到笔记');
  };

  const askQuestion = async () => {
    const question = qaQuestion.trim();
    if (!question || asking || !pages.length) return;
    const startedInScope = scopeRef.current;
    const controller = new AbortController();
    qaControllerRef.current?.abort();
    qaControllerRef.current = controller;
    setAsking(true);
    setQaError('');
    setQaSaveFeedback('');
    try {
      const turn = await askPaperQuestion({ ...paper, fullTextStatus: 'fulltext' }, pages, question, controller.signal, qaTurns);
      if (!controller.signal.aborted && scopeRef.current === startedInScope) {
        setQaTurns(current => [...current, turn].slice(-8));
        setQaQuestion('');
      }
    } catch (cause) {
      if (!controller.signal.aborted && scopeRef.current === startedInScope) setQaError(cause instanceof Error ? cause.message : '论文问答失败，请重试。');
    } finally {
      if (qaControllerRef.current === controller) { qaControllerRef.current = undefined; setAsking(false); }
    }
  };

  const saveAnswer = async (turn: ReaderQaTurn) => {
    const citations = canTrustAnchors
      ? turn.citations.map(item => `第 ${item.page} 页原文：${item.quote}`).join('\n')
      : '';
    const body = `论文：${paper.title}\n问题：${turn.question}\n回答：${turn.answer}${citations ? `\n核对引文：\n${citations}` : '\n未能核验原文引文，内容需要人工核对。'}\n说明：AI 问答内容仅供参考，保存时未视为已核实结论。`;
    const saved = await saveNoteAddition(body, '回答已保存到个人笔记');
    setQaSaveFeedback(saved ? '回答已保存到个人笔记' : '回答保存失败，请检查笔记保存状态。');
  };

  const notifyLiteratureSearch = () => {
    const query = selection?.anchor.quote ?? searchQuery.trim();
    if (!query) { setSearchMessage('先选取原文或输入检索词。'); return; }
    if (!onSearchLiterature) { setSearchMessage('当前界面未提供论文库检索回调。'); return; }
    onSearchLiterature(query.slice(0, 500));
    setSearchMessage('已将检索词交给论文库检索');
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.repeat) return;
      const key = event.key.toLowerCase();
      if (key !== 'f' && key !== 'l' && key !== 'e' && key !== 'n') return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return;
      event.preventDefault();
      if (key === 'f') notifyLiteratureSearch();
      else if (key === 'l') { if (selection) handleSearch(selection.anchor.quote); }
      else if (key === 'e') explainSelection();
      else if (key === 'n') void saveManualAnnotation();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection, notifyLiteratureSearch, handleSearch, explainSelection, saveManualAnnotation]);

  const handlePdfPageChange = (nextPage: number) => {
    const found = pages.findIndex(item => item.page === nextPage);
    setPageIndex(found >= 0 ? found : Math.min(Math.max(nextPage - 1, 0), Math.max(pages.length - 1, 0)));
  };

  const tabItems: Array<{ id: ReaderTab; label: string; icon: typeof BookOpenText }> = [
    { id: 'overview', label: '论文概览', icon: BookOpenText }, { id: 'annotations', label: '智能批注', icon: Highlighter },
    { id: 'notes', label: '我的笔记', icon: NotebookPen }, { id: 'qa', label: '论文问答', icon: MessageCircleQuestion },
  ];
  const pageParagraphs = paragraphs.filter(item => item.page === page?.page);

  return (
    <div className="dialog-backdrop reading-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="pdf-dialog reading-dialog" role="dialog" aria-modal="true" aria-labelledby="pdf-dialog-title">
        <header className="pdf-dialog-header reading-header">
          <div className="pdf-dialog-title-group">
            <span className="dialog-file-icon"><FileText size={18} /></span>
            <div><h2 id="pdf-dialog-title">论文原文与笔记</h2><p title={paper.title}>{paper.title}</p></div>
          </div>
          <div className="reader-header-meta"><span>{pages.length ? `${pages.length} 页本地文本` : '本地阅读空间'}</span><button className="icon-button" type="button" aria-label="关闭阅读器" onClick={onClose}><X size={19} /></button></div>
        </header>

        {loading ? <div className="reader-loading"><LoaderCircle className="spin" size={22} />读取本地论文…</div> : documentError && !record && !readerPaper.annotations?.length ? (
          <div className="reader-error"><FileText size={22} /><strong>无法打开论文</strong><p>{documentError}</p></div>
        ) : (
          <div className="reading-workspace">
            <aside className="reader-pages">
              <div className="reader-pages-label">文档页码 <span>{pages.length}</span></div>
              {pages.map((item, index) => (
                <button key={`${item.page}-${index}`} type="button" className={`reader-page-button ${pageIndex === index ? 'active' : ''}`} onClick={() => setPageIndex(index)}>
                  <span>第 {item.page} 页</span><small>{item.text.slice(0, 88) || '此页没有可提取文字'}</small>
                </button>
              ))}
              {!pages.length && <p className="reader-sidebar-empty">已保存 PDF 文件，可切换到 PDF 对照阅读。</p>}
            </aside>

            <main className="reader-main-column">
              <div className="reader-document-toolbar">
                <div className="reader-mode-switch" role="group" aria-label="原文阅读方式">
                  <button type="button" className={mode === 'compare' ? 'active' : ''} onClick={() => setMode('compare')} disabled={!hasPdf}><FileText size={14} />PDF 对照</button>
                  <button type="button" className={mode === 'text' ? 'active' : ''} onClick={() => setMode('text')}><BookOpenText size={14} />文本阅读</button>
                </div>
                <span className="reader-document-page">第 {page?.page ?? 0} / {pages.length || paper.pageCount || 0} 页</span>
              </div>

              {mode === 'compare' && hasPdf && pdfData ? <div className="reader-pdf-pane">
                <PdfCanvasViewer data={pdfData} page={page?.page ?? pageIndex + 1} title="PDF 原文" onPageChange={handlePdfPageChange} />
              </div> : mode === 'compare' && !hasPdf ? <div className="reader-no-pdf"><FileText size={23} /><strong>PDF 文件暂不可用</strong><span>已保存的分页文本仍可用于搜索、批注、笔记和论文问答。</span><button type="button" className="button button-outline button-small" onClick={() => setMode('text')}>打开文本阅读</button></div> : (
                <div className="reader-text-view" onMouseUp={captureSelection} onKeyUp={captureSelection}>
                  {pageParagraphs.length ? pageParagraphs.map(paragraph => renderParagraphText(paragraph, validAnnotations, canTrustAnchors ? searchResults : [], (id, element) => {
                    if (element) paragraphElementsRef.current.set(id, element); else paragraphElementsRef.current.delete(id);
                  })) : <div className="reader-text-empty">{page ? '此页没有可提取的文字，扫描件可能需要 OCR。' : '选择文档页码开始阅读。'}</div>}
                </div>
              )}

              <div className="reader-selection-tools">
                {selection ? <>
                  <div className="reader-selection-quote"><span>已选原文 · 第 {selection.anchor.page} 页</span><q>{selection.anchor.quote}</q></div>
                  <div className="reader-selection-actions">
                    <select aria-label="批注类别" value={annotationCategory} onChange={event => setAnnotationCategory(event.target.value as ReaderAnnotationCategory)}>
                      {CATEGORY_OPTIONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                    <input aria-label="批注内容" value={annotationComment} maxLength={1200} onChange={event => setAnnotationComment(event.target.value)} placeholder="写下你的观察…" />
                    <button className="button button-outline button-small" type="button" onClick={() => handleSearch(selection.anchor.quote)}><Search size={13} />查本篇<span className="reader-kbd">Ctrl+Shift+L</span></button>
                    <button className="button button-outline button-small" type="button" onClick={notifyLiteratureSearch}><FileSearch size={13} />搜论文<span className="reader-kbd">Ctrl+Shift+F</span></button>
                    <button className="button button-outline button-small" type="button" disabled={explainBusy || !canTrustAnchors} onClick={explainSelection}><Sparkles size={13} />{explainBusy ? '解释中…' : 'AI 解释'}<span className="reader-kbd">Ctrl+Shift+E</span></button>
                    <button className="button button-primary button-small" type="button" disabled={!annotationComment.trim() || annotationSaveBusy || !canTrustAnchors} onClick={() => void saveManualAnnotation()}><Highlighter size={13} />添加批注<span className="reader-kbd">Ctrl+Shift+N</span></button>
                    <button className="button button-outline button-small" type="button" disabled={excerptBusy || noteBusy || !canTrustAnchors} onClick={() => void saveSelectionExcerpt()}><NotebookPen size={13} />加入笔记</button>
                  </div>
                </> : <span className="reader-selection-hint">文本阅读模式下选取同一段内原文，即可查本篇、搜论文、AI 解释、添加批注或加入笔记。</span>}
              </div>
              {saveFeedback && <p className="reader-save-feedback" role="status">{saveFeedback}</p>}
              <div className="reader-page-controls">
                <button type="button" className="button button-quiet button-small" disabled={!pages.length || pageIndex === 0} onClick={() => setPageIndex(value => Math.max(0, value - 1))}><ChevronLeft size={15} />上一页</button>
                <span>第 {page?.page ?? 0} / {pages.length || paper.pageCount || 0} 页</span>
                <button type="button" className="button button-quiet button-small" disabled={!pages.length || pageIndex >= pages.length - 1} onClick={() => setPageIndex(value => Math.min(pages.length - 1, value + 1))}>下一页<ChevronRight size={15} /></button>
              </div>
            </main>

            <aside className="reader-tools-pane">
              {fileVersionNotice && <p className="reader-version-warning reader-version-global" role="status">{fileVersionNotice}</p>}
              <div className="reader-search-box">
                <label htmlFor="reader-paper-search">在本篇分页文本中查找</label>
                <div className="reader-search-field"><input id="reader-paper-search" value={searchQuery} maxLength={120} onChange={event => setSearchQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') handleSearch(); }} placeholder="输入关键词或短语" /><button type="button" aria-label="查找本篇" onClick={() => handleSearch()}><Search size={15} /></button></div>
                <div className="reader-search-result-row"><span>{searchMessage}</span>{searchResults.length > 0 && <button type="button" onClick={() => { setSearchResults([]); setSearchMessage(''); }}>清除</button>}</div>
                {searchResults.length > 0 && <div className="reader-search-results">{searchResults.map((result, index) => <button type="button" disabled={!canTrustAnchors} key={`${result.anchor.paragraphId}-${result.anchor.start}-${index}`} onClick={() => navigateToAnchor(result.anchor)}><small>第 {result.anchor.page} 页</small><span>{result.excerpt}</span></button>)}</div>}
              </div>

              <div className="reader-pane-tabs" role="tablist" aria-label="阅读工具">
                {tabItems.map(({ id, label, icon: Icon }) => <button key={id} type="button" role="tab" aria-selected={activeTab === id} className={activeTab === id ? 'active' : ''} onClick={() => setActiveTab(id)}><Icon size={14} /><span>{label}</span></button>)}
              </div>
              <div className="reader-tool-content" role="tabpanel">
                {toolError && <div className="reader-tool-error" role="alert"><span>{toolError}</span><button type="button" aria-label="关闭提示" onClick={() => setToolError('')}><XCircle size={14} /></button></div>}

                {activeTab === 'overview' && <section className="reader-overview-panel">
                  <div className="reader-panel-heading"><div><span className="reader-kicker">READING CARD</span><h3>论文精读卡</h3></div><div className="reader-panel-actions"><button type="button" className="button button-outline button-small" disabled={!currentCard || !onUpdatePaper || noteBusy} onClick={() => void saveCardToNotes()}><NotebookPen size={13} />保存到笔记</button><button type="button" className="button button-outline button-small" disabled={cardBusy || !pages.length || !canTrustAnchors} onClick={createCard}><BrainCircuit size={13} />{cardBusy ? '生成中…' : currentCard ? '重新生成' : '生成精读卡'}</button></div></div>
                  <p className="reader-trust-note">仅根据本篇已保存分页文本整理。每项内容需有可核对的原文锚点，缺少证据时标为“未报告”。</p>
                  {currentCard ? <div className="reader-card-grid">{READER_CARD_FIELDS.map(field => {
                    const evidence = currentCard.evidence?.filter(item => item.field === field && canTrustAnchors && validateReaderAnchor(item.anchor, paragraphs, anchorValidationHash, paper.id)) ?? [];
                    const value = evidence.length ? currentCard[field] || '未报告' : '未报告';
                    return <article className="reader-card-field" key={field}><h4>{readerCardFieldLabel(field)}</h4><p className={value === '未报告' ? 'is-missing' : ''}>{value}</p>{evidence.map((item, index) => <button className="reader-card-citation" type="button" key={`${item.anchor.paragraphId}-${index}`} onClick={() => navigateToAnchor(item.anchor)}>已核对 · 第 {item.anchor.page} 页 · “{item.anchor.quote.slice(0, 90)}”</button>)}</article>;
                  })}</div> : <div className="reader-empty-card"><Sparkles size={18} /><span>精读卡会覆盖研究背景、目标、问题、创新、方法、实验、数据与指标、结果、局限、复现和课题相关性。</span></div>}
                  {searchResults.length > 0 && <div className="reader-inline-search-results"><h4>本篇检索结果</h4>{searchResults.slice(0, 6).map((result, index) => <button type="button" disabled={!canTrustAnchors} key={`${result.anchor.paragraphId}-${result.anchor.start}-${index}`} onClick={() => navigateToAnchor(result.anchor)}><small>第 {result.anchor.page} 页</small>{result.excerpt}</button>)}</div>}
                </section>}

                {activeTab === 'annotations' && <section className="reader-annotations-panel">
                  {selectedExplanation && <article className="reader-explanation"><div><Sparkles size={14} /><strong>AI 解释</strong><button type="button" disabled={!canTrustAnchors} onClick={() => navigateToAnchor(selectedExplanation.anchor)}>查看第 {selectedExplanation.anchor.page} 页原文</button></div><q>{selectedExplanation.anchor.quote}</q><p>{selectedExplanation.explanation}</p><small>解释依据所选段落生成，请结合原文核对。</small><button className="reader-answer-save" type="button" disabled={!onUpdatePaper || noteBusy} onClick={() => void saveExplanationToNotes()}><NotebookPen size={13} />保存解释到笔记</button></article>}
                  <div className="reader-panel-heading"><div><span className="reader-kicker">ANNOTATION</span><h3>精读建议与批注</h3></div><button type="button" className="button button-outline button-small" disabled={suggestionBusy || !pages.length || !canTrustAnchors} onClick={generateSuggestions}><Sparkles size={13} />{suggestionBusy ? '分析中…' : '生成 AI 建议'}</button></div>
                  <p className="reader-trust-note">本地关键词和模型建议都必须匹配本篇原文锚点。建议需手动接受才会保存，忽略仅对本次打开有效。</p>
                  {visibleSuggestions.length ? <div className="reader-suggestion-list">{visibleSuggestions.map(suggestion => <article className="reader-suggestion" key={suggestion.id}>
                    <div className="reader-suggestion-meta"><span>{CATEGORY_OPTIONS.find(item => item.value === suggestion.category)?.label ?? suggestion.category}</span><small>{suggestion.source === 'local' ? '本地规则' : 'AI 建议'} · 第 {suggestion.anchor.page} 页</small><button type="button" onClick={() => navigateToAnchor(suggestion.anchor)}>定位</button></div>
                    <q>{suggestion.anchor.quote.slice(0, 260)}</q><p>{suggestion.comment}</p>
                    <div className="reader-suggestion-actions"><button className="button button-primary button-small" type="button" disabled={annotationSaveBusy || !canTrustAnchors} onClick={() => void addSuggestion(suggestion)}><Check size={13} />接受并保存</button><button className="button button-quiet button-small" type="button" onClick={() => ignoreSuggestion(suggestion.id)}>忽略</button></div>
                  </article>)}</div> : <div className="reader-empty-card"><Highlighter size={17} /><span>暂无建议。可选取一段原文添加批注，或生成 AI 锚定建议。</span></div>}
                  <div className="reader-saved-annotations"><h4>已保存批注 <span>{validAnnotations.length}</span></h4>
                    {canTrustAnchors && validAnnotations.length ? validAnnotations.map(annotation => <article className="reader-saved-annotation" key={annotation.id}>
                      <div className="reader-saved-annotation-head"><button type="button" onClick={() => navigateToAnchor(annotation.anchor)}>第 {annotation.anchor.page} 页 · 查看原文</button><span>{annotationSourceLabel(annotation.source)}</span></div>
                      <q>{annotation.anchor.quote}</q>
                      <div className="reader-edit-annotation"><select aria-label="批注类别" value={editingCategories[annotation.id] ?? annotation.category} onChange={event => setEditingCategories(current => ({ ...current, [annotation.id]: event.target.value as ReaderAnnotationCategory }))}>{CATEGORY_OPTIONS.map(item => <option value={item.value} key={item.value}>{item.label}</option>)}</select><textarea aria-label="编辑批注" value={editingComments[annotation.id] ?? annotation.comment} maxLength={1200} onChange={event => setEditingComments(current => ({ ...current, [annotation.id]: event.target.value }))} /></div>
                      <div className="reader-suggestion-actions"><button className="button button-outline button-small" type="button" disabled={annotationSaveBusy} onClick={() => void updateAnnotation(annotation)}>保存修改</button><button className="button button-quiet button-small reader-delete-button" type="button" disabled={annotationSaveBusy} onClick={() => void deleteAnnotation(annotation.id)}>删除</button></div>
                    </article>) : <p className="reader-empty-line">接受精读建议或从选中原文添加的批注会出现在这里。</p>}
                  </div>
                  {staleAnnotations.length > 0 && <details className="reader-history-annotations"><summary>待重新核对的历史批注 <span>{staleAnnotations.length}</span></summary><p className="reader-trust-note">这些批注的文件版本或原文锚点无法验证。仅保留供查看，不能定位、高亮或作为证据。</p><div className="reader-suggestion-list">{staleAnnotations.map(annotation => <article className="reader-saved-annotation is-stale" key={annotation.id}><div className="reader-saved-annotation-head"><span>第 {Number.isInteger(annotation.anchor?.page) ? annotation.anchor.page : '未知'} 页 · 仅历史记录</span><span>{annotationSourceLabel(annotation.source)}</span></div><q>{annotation.anchor?.quote || '未保存原文摘录'}</q><p className="reader-history-comment">{annotation.comment || '（无批注内容）'}</p><small>原文件版本：{annotation.anchor?.fileHash || '未保存或已清除，无法确认'} · 原锚点：{annotation.anchor?.paragraphId || '缺失'}</small><button className="button button-quiet button-small reader-delete-button" type="button" disabled={annotationSaveBusy} onClick={() => void deleteAnnotation(annotation.id)}>删除历史批注</button></article>)}</div></details>}
                </section>}

                {activeTab === 'notes' && <section className="reader-notes-panel">
                  <div className="reader-panel-heading"><div><span className="reader-kicker">MY NOTES</span><h3>我的笔记</h3></div></div>
                  <p className="reader-trust-note">可编辑整份现有笔记，并通过下方按钮显式保存。新增精读卡、解释或问答时会附加到当前编辑内容之后。</p>
                  <label className="reader-note-label" htmlFor="reader-note-draft">全部笔记内容</label>
                  <textarea id="reader-note-draft" className="reader-note-draft" value={noteDraft} disabled={noteBusy || excerptBusy} onChange={event => setNoteDraft(event.target.value)} placeholder="编辑或添加论文笔记…" />
                  <div className="reader-note-footer"><span>{noteDraft.length} 字</span><button className="button button-primary button-small" type="button" disabled={noteBusy || excerptBusy || !onUpdatePaper || noteDraft === localNotes} onClick={() => void saveAllNotes()}><Check size={13} />{noteBusy ? '保存中…' : '保存全部笔记'}</button></div>
                  {selection && <button type="button" className="reader-note-quote-link" disabled={!canTrustAnchors} onClick={() => void saveSelectionExcerpt()}><NotebookPen size={13} />将第 {selection.anchor.page} 页选中原文加入个人笔记</button>}
                </section>}

                {activeTab === 'qa' && <section className="reader-qa-panel">
                  <div className="reader-panel-heading"><div><span className="reader-kicker">PAPER Q&A</span><h3>论文问答</h3></div></div>
                  <div className="reader-qa-heading"><BrainCircuit size={14} /><span>仅基于本篇本地分页文本回答</span></div>
                  <div className="reader-qa-transcript" aria-live="polite">
                    {!qaTurns.length && <p className="reader-qa-empty">可询问研究问题、方法、实验或局限。模型返回的引文会逐页核验后显示。</p>}
                    {qaTurns.map((turn, index) => <article className="reader-qa-turn" key={`${index}-${turn.question}`}>
                      <strong className="reader-qa-question">{turn.question}</strong><p className="reader-qa-answer">{turn.answer}</p>
                      {turn.citations.length ? <div className="reader-qa-citations">{turn.citations.map((citation, citationIndex) => {
                        const anchor = canTrustAnchors ? createReaderAnchor(paper.id, paper.fileHash, pages, citation.page, citation.quote) : undefined;
                        return <button key={`${citation.page}-${citationIndex}`} type="button" disabled={!canTrustAnchors} onClick={() => anchor && navigateToAnchor(anchor)}><span>{canTrustAnchors ? '已核验' : '文件版本未核验'} · PDF 第 {citation.page} 页</span><q>{citation.quote}</q></button>;
                      })}</div> : <p className="reader-qa-no-citations">本次回答没有可在原文中核对的直接引文，请人工查看全文。</p>}
                      {turn.truncated && <small className="reader-qa-truncated">正文较长，问答使用分页抽样文本（{turn.usedTokens} tokens 预算）。</small>}
                      <button className="reader-answer-save" type="button" disabled={noteBusy || !onUpdatePaper} onClick={() => void saveAnswer(turn)}><NotebookPen size={13} />保存回答到笔记</button>
                    </article>)}
                    {asking && <p className="reader-qa-working"><LoaderCircle className="spin" size={14} />正在阅读所选论文…</p>}
                    {qaError && <p className="reader-qa-error" role="alert">{qaError}</p>}
                  </div>
                  {qaSaveFeedback && <p className="reader-save-feedback" role="status">{qaSaveFeedback}</p>}
                  <form className="reader-qa-form" onSubmit={event => { event.preventDefault(); void askQuestion(); }}>
                    <textarea aria-label="询问论文" value={qaQuestion} maxLength={1200} onChange={event => { setQaQuestion(event.target.value); setQaError(''); }} placeholder="询问这篇论文…" rows={2} />
                    {asking ? <button className="button button-outline button-small" type="button" onClick={() => qaControllerRef.current?.abort()}>停止</button> : <button className="button button-primary button-small" type="submit" disabled={!qaQuestion.trim()}><Send size={13} />提问</button>}
                  </form>
                </section>}
              </div>
            </aside>
          </div>
        )}
      </section>
    </div>
  );
}
