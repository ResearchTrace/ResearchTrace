import { useEffect, useRef, useState } from 'react';
import { BookOpen, ExternalLink, FileText, ShieldCheck, X } from 'lucide-react';
import { isVerifiedPaper, normalizeDoi } from '../lib/metadata';
import { getSafeHttpUrl, getTrustedOpenAccessPdfUrl } from '../lib/paper-preview';
import { pdfLinks } from '../lib/pdf-sources';
import type { Paper } from '../types';
import { PdfCanvasViewer } from './PdfCanvasViewer';
import './PaperPreviewDialog.css';

export function PaperPreviewDialog({paper,onClose,onReadLocal}:{paper:Paper;onClose:()=>void;onReadLocal:(paper:Paper)=>void}) {
  const [previewPaperId, setPreviewPaperId] = useState<string>();
  const showRemotePreview = previewPaperId === paper.id;
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const candidates = pdfLinks([paper.openAccessPdfUrl, ...(paper.pdfAlternatives ?? [])]);
  const [selectedUrl, setSelectedUrl] = useState('');
  const remotePdfUrl = getTrustedOpenAccessPdfUrl(candidates.includes(selectedUrl) ? selectedUrl : candidates[0]);
  const sourceUrl = getSafeHttpUrl(paper.sourceUrl);
  const openAccessUrl = getSafeHttpUrl(paper.openAccessUrl);
  const verificationRecordUrl = getSafeHttpUrl(paper.metadataCheck?.recordUrl);
  const normalizedDoi = normalizeDoi(paper.doi);
  const doiUrl = normalizedDoi
    ? `https://doi.org/${normalizedDoi.split('/').map(part => encodeURIComponent(part)).join('/')}`
    : undefined;
  const verified = isVerifiedPaper(paper);
  const verification = paper.metadataCheck;
  const localPdfAvailable = paper.fullTextStatus === 'fulltext';
  const hasAnyPdf = localPdfAvailable || Boolean(remotePdfUrl);

  useEffect(() => {
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus({ preventScroll: true });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )).filter(element => element.getAttribute('aria-hidden') !== 'true');
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === dialog || active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === dialog || active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, []);

  const verificationLabel = verified
    ? '书目核验通过'
    : paper.isRetracted || verification?.status === 'retracted'
      ? '记录标记为撤稿'
      : verification?.status === 'conflict'
        ? '书目信息存在冲突'
        : verification?.status === 'verified'
          ? '核验记录与当前书目信息不匹配，需重新核验'
          : '尚未通过书目核验';
  const checkedAt = verification?.checkedAt
    ? Number.isNaN(Date.parse(verification.checkedAt))
      ? verification.checkedAt
      : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(verification.checkedAt))
    : '未记录';

  return (
    <div
      className="paper-preview-backdrop"
      role="presentation"
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section
        className="paper-preview-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="paper-preview-dialog-title"
        aria-describedby="paper-preview-dialog-description"
        tabIndex={-1}
      >
        <header className="paper-preview-header">
          <span className="paper-preview-mark" aria-hidden="true"><FileText size={19} /></span>
          <div className="paper-preview-heading">
            <span className="paper-preview-kicker">PAPER RECORD</span>
            <h2 id="paper-preview-dialog-title">文献预览</h2>
            <p id="paper-preview-dialog-description">书目信息与摘要 · 全文由来源站点或本地文件提供</p>
          </div>
          <button ref={closeButtonRef} className="paper-preview-close" type="button" aria-label="关闭文献预览" onClick={onClose}>
            <X size={19} />
          </button>
        </header>

        <div className="paper-preview-content">
          <section className="paper-preview-record" aria-labelledby="paper-preview-title">
            <div className="paper-preview-record-topline">
              <span>书目记录</span>
              <span className={`paper-preview-verification-chip ${verified ? 'is-verified' : 'is-pending'}`}>
                <ShieldCheck size={14} />{verificationLabel}
              </span>
            </div>
            <h1 id="paper-preview-title">{paper.title}</h1>
            <p className="paper-preview-authors">{paper.authors.length ? paper.authors.join(' · ') : '作者未提供'}</p>

            <dl className="paper-preview-metadata">
              <div><dt>年份</dt><dd>{paper.year ?? '未提供'}</dd></div>
              <div><dt>发表日期</dt><dd>{paper.publicationDate || '未提供'}</dd></div>
              <div><dt>期刊或会议</dt><dd>{paper.venue || '期刊或会议未提供'}</dd></div>
              <div><dt>元数据来源</dt><dd>{paper.source}</dd></div>
            </dl>

            <div className="paper-preview-links" aria-label="论文来源链接">
              {paper.doi && (doiUrl
                ? <a href={doiUrl} target="_blank" rel="noopener noreferrer">DOI <span>{paper.doi}</span><ExternalLink size={13} /></a>
                : <span>DOI <span>{paper.doi}</span></span>)}
              {sourceUrl && <a href={sourceUrl} target="_blank" rel="noopener noreferrer"><strong>来源记录</strong><span className="paper-preview-link-url">{sourceUrl}</span><ExternalLink size={13} /></a>}
              {openAccessUrl && <a href={openAccessUrl} target="_blank" rel="noopener noreferrer"><strong>开放获取来源页面</strong><span className="paper-preview-link-url">{openAccessUrl}</span><ExternalLink size={13} /></a>}
              {!doiUrl && !sourceUrl && !openAccessUrl && !paper.doi && <span className="paper-preview-no-links">未提供外部来源链接</span>}
            </div>
          </section>

          <section className="paper-preview-abstract" aria-labelledby="paper-preview-abstract-title">
            <div className="paper-preview-section-heading">
              <span className="paper-preview-section-index">01</span>
              <h3 id="paper-preview-abstract-title">摘要</h3>
            </div>
            {paper.abstract?.trim()
              ? <p>{paper.abstract}</p>
              : <p className="paper-preview-abstract-empty">这条记录没有提供摘要。</p>}
          </section>

          <section className="paper-preview-verification" aria-labelledby="paper-preview-verification-title">
            <div className="paper-preview-section-heading">
              <span className="paper-preview-section-index">02</span>
              <h3 id="paper-preview-verification-title">书目核验</h3>
            </div>
            <div className={`paper-preview-verification-summary ${verified ? 'is-verified' : 'is-pending'}`}>
              <ShieldCheck size={17} />
              <strong>{verificationLabel}</strong>
            </div>
            <dl className="paper-preview-check-details">
              <div><dt>核验提供方</dt><dd>{verification?.provider || '未记录'}</dd></div>
              <div><dt>核验时间</dt><dd>{checkedAt}</dd></div>
              {verificationRecordUrl && <div><dt>核验记录</dt><dd><a href={verificationRecordUrl} target="_blank" rel="noopener noreferrer">打开记录<ExternalLink size={12} /></a></dd></div>}
            </dl>
            <div className="paper-preview-reasons">
              <span>核验说明</span>
              {verification?.reasons.length
                ? <ul>{verification.reasons.map((reason, index) => <li key={`${index}-${reason}`}>{reason}</li>)}</ul>
                : <p>{paper.verificationNote || '没有可用的核验原因说明。'}</p>}
            </div>
          </section>

          {paper.journalIndexes?.length ? (
            <section className="paper-preview-indexes" aria-labelledby="paper-preview-indexes-title">
              <div className="paper-preview-section-heading">
                <span className="paper-preview-section-index">03</span>
                <h3 id="paper-preview-indexes-title">期刊索引信息</h3>
              </div>
              <ul>
                {paper.journalIndexes.map((entry, index) => (
                  <li key={`${entry.index}-${entry.issn}-${entry.year}-${index}`}>
                    <strong>{entry.index}</strong>
                    <span>来源 {entry.source}</span>
                    <span>年份 {entry.year}</span>
                    <span>版本 {entry.version}</span>
                    {entry.issn && <span>ISSN {entry.issn}</span>}
                  </li>
                ))}
              </ul>
            </section>
          ) : <p className="paper-preview-abstract-empty">收录未核验</p>}

          <section className={`paper-preview-fulltext ${hasAnyPdf ? 'has-fulltext' : 'no-fulltext'}`} aria-labelledby="paper-preview-fulltext-title">
            <div className="paper-preview-section-heading">
              <span className="paper-preview-section-index">{paper.journalIndexes?.length ? '04' : '03'}</span>
              <h3 id="paper-preview-fulltext-title">全文与阅读</h3>
            </div>
            {localPdfAvailable ? (
              <p className="paper-preview-fulltext-message">本地已保存 PDF，可在应用内阅读。</p>
            ) : remotePdfUrl ? (
              <p className="paper-preview-fulltext-message">来源提供了公开 PDF 地址。应用会尝试读取文件并绘制页面，是否可访问仍取决于来源站点。</p>
            ) : (
              <div className="paper-preview-no-fulltext">
                <strong>{paper.fullTextStatus === 'abstract-only' ? '目前只有书目与摘要，没有可用全文。' : '目前只有书目，没有可用全文。'}</strong>
                <span>{openAccessUrl ? '开放获取链接指向来源页面，不能据此确认它是 PDF。' : '此记录没有本地 PDF 或明确的公开 PDF 地址。'}</span>
              </div>
            )}

            {candidates.length > 1 && <label>公开 PDF 来源（{candidates.length}）
              <select style={{maxWidth:'100%'}} value={remotePdfUrl} onChange={event => setSelectedUrl(event.target.value)}>
                {candidates.map((url,i) => <option key={url} value={url}>{i+1}. {new URL(url).hostname}</option>)}
              </select></label>}
            <div className="paper-preview-actions">
              {localPdfAvailable && (
                <button className="paper-preview-button paper-preview-button-primary" type="button" onClick={() => { onReadLocal(paper); onClose(); }}>
                  <BookOpen size={16} />阅读本地 PDF
                </button>
              )}
              {remotePdfUrl && (
                <button
                  className="paper-preview-button paper-preview-button-secondary"
                  type="button"
                  aria-expanded={showRemotePreview}
                  onClick={() => setPreviewPaperId(value => value === paper.id ? undefined : paper.id)}
                >
                  <FileText size={16} />{showRemotePreview ? '收起公开 PDF 预览' : '预览公开 PDF'}
                </button>
              )}
              {remotePdfUrl && (
                <a className="paper-preview-button paper-preview-button-link" href={remotePdfUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink size={15} />打开来源 PDF（浏览器可能下载）
                </a>
              )}
            </div>

            {showRemotePreview && remotePdfUrl && (
              <div className="paper-preview-remote-viewer">
                <p>应用会读取公开 PDF 字节并在这里绘制页面。若来源禁止跨域读取或返回的内容不是 PDF，请使用来源链接。</p>
                <PdfCanvasViewer key={remotePdfUrl} title={`${paper.title} 的公开 PDF`} url={remotePdfUrl} />
              </div>
            )}
          </section>
        </div>
      </section>
    </div>
  );
}
