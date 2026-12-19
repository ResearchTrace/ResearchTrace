import { useEffect } from 'react';
import type { JournalIndexCatalog, JournalRankingCatalog, WoSIndex } from '../types';
import { countActiveFilters, createSearchCriteria, type SearchCriteria } from '../lib/search-criteria';
import './SearchFilters.css';

const TIME_BANDS = [
  { value: 'last-year', label: '近一年' }, { value: 'one-three', label: '1–3 年' },
  { value: 'three-five', label: '3–5 年' }, { value: 'older-five', label: '5 年以上' },
] as const;
const INDEX_NAMES: Array<[WoSIndex, string]> = [
  ['SCIE', '科学引文索引扩展'], ['SSCI', '社会科学引文索引'], ['AHCI', '艺术与人文科学引文索引'], ['ESCI', '新兴来源引文索引'],
];
const toggle = <T,>(values: T[], value: T): T[] => values.includes(value) ? values.filter(item => item !== value) : [...values, value];

export interface SearchFiltersProps {
  criteria: SearchCriteria;
  onChange: (next: SearchCriteria) => void;
  catalog?: JournalRankingCatalog;
  indexCatalog?: JournalIndexCatalog;
  disabled: boolean;
  onImport: () => void;
  onTemplate: () => void;
  onImportIndexes: () => void;
  onIndexTemplate: () => void;
  onApply: () => void;
}

export function SearchFilters({ criteria, onChange, catalog, indexCatalog, disabled, onImport, onTemplate, onImportIndexes, onIndexTemplate, onApply }: SearchFiltersProps) {
  const indexYears = [...new Set((indexCatalog?.entries ?? []).map(entry => entry.year))].sort((a, b) => b - a);
  const latestYear = indexYears[0];
  useEffect(() => {
    if (disabled || latestYear === undefined || criteria.indexYear !== undefined && indexYears.includes(criteria.indexYear)) return;
    onChange({ ...criteria, indexYear: latestYear, wosIndexes: [] });
  }, [latestYear, criteria, disabled, onChange, indexYears]);
  const indexEntries = (indexCatalog?.entries ?? []).filter(entry => entry.year === criteria.indexYear);
  const availableIndexes = new Set(indexEntries.map(entry => entry.index));
  const rankingYears = [...new Set((catalog?.entries ?? []).map(entry => entry.year))].sort((a, b) => b - a);

  return <section className="sf-filter sf-horizontal" aria-label="文献筛选器">
    <header className="sf-header">
      <h2 className="sf-title">筛选范围 <span className="sf-active-count">{countActiveFilters(criteria)} 项</span></h2>
      <button className="sf-clear" type="button" disabled={disabled} onClick={() => onChange(createSearchCriteria())}>清除全部</button>
    </header>
    <div className="sf-sections">
      <details className="sf-section" open>
        <summary className="sf-summary">发表时间<span className="sf-summary-mark" aria-hidden="true"/></summary>
        <fieldset className="sf-fieldset"><legend className="sf-visually-hidden">按发表时间筛选</legend>
          <div className="sf-check-list">{TIME_BANDS.map(({ value, label }) => <label className="sf-check-row" key={value}>
            <input type="checkbox" checked={criteria.timeBands.includes(value)} disabled={disabled} onChange={() => onChange({ ...criteria, timeBands: toggle(criteria.timeBands, value) })}/><span>{label}</span>
          </label>)}</div>
        </fieldset>
      </details>
      <details className="sf-section" open>
        <summary className="sf-summary">文献类型<span className="sf-summary-mark" aria-hidden="true"/></summary>
        <fieldset className="sf-fieldset"><legend className="sf-visually-hidden">按文献类型筛选</legend>
          <div className="sf-check-list">{(['article', 'review'] as const).map(value => <label className="sf-check-row" key={value}>
            <input type="checkbox" checked={criteria.workTypes.includes(value)} disabled={disabled} onChange={() => onChange({ ...criteria, workTypes: toggle(criteria.workTypes, value) })}/><span>{value === 'article' ? '研究论文' : '综述'}</span>
          </label>)}</div>
        </fieldset>
      </details>
      <details className="sf-section" open>
        <summary className="sf-summary">收录索引<span className="sf-summary-mark" aria-hidden="true"/></summary>
        <fieldset className="sf-fieldset"><legend className="sf-visually-hidden">Web of Science 收录索引</legend>
          <div className="sf-check-list">{INDEX_NAMES.map(([value, label]) => <label className="sf-check-row" key={value} title={label}>
            <input type="checkbox" aria-label={value} checked={criteria.wosIndexes.includes(value)} disabled={disabled || !availableIndexes.has(value)} onChange={() => onChange({ ...criteria, wosIndexes: toggle(criteria.wosIndexes, value) })}/><span>{value}</span>
          </label>)}</div>
          {indexYears.length > 0 ? <>
            <label className="sf-year-label" htmlFor="sf-index-year">收录数据年份</label>
            <select id="sf-index-year" className="sf-year-select" value={criteria.indexYear ?? ''} disabled={disabled} onChange={event => onChange({ ...criteria, indexYear: Number(event.target.value), wosIndexes: [] })}>
              {indexYears.map(year => <option key={year} value={year}>{year}</option>)}
            </select>
            <p className="sf-source-line" title={indexEntries.map(entry => `${entry.source} · ${entry.version}`).join('；')}>
              {indexEntries[0]?.source} · {indexEntries[0]?.version}
            </p>
          </> : <p className="sf-empty-message">收录未核验，导入可靠目录后启用。</p>}
          <div className="sf-catalog-actions">
            <button className="sf-button sf-button-primary" type="button" disabled={disabled} onClick={onImportIndexes}>导入收录目录</button>
            <button className="sf-button sf-button-secondary" type="button" disabled={disabled} onClick={onIndexTemplate}>模板</button>
          </div>
        </fieldset>
      </details>
      <details className="sf-section" open>
        <summary className="sf-summary">检索选项<span className="sf-summary-mark" aria-hidden="true"/></summary>
        <fieldset className="sf-fieldset"><legend className="sf-visually-hidden">其他检索选项</legend>
          <div className="sf-check-list">
            <label className="sf-check-row"><input type="checkbox" checked={criteria.openAccessOnly} disabled={disabled} onChange={event => onChange({ ...criteria, openAccessOnly: event.target.checked })}/><span>仅开放获取</span></label>
            <label className="sf-check-row"><input type="checkbox" checked={criteria.bilingual} disabled={disabled} onChange={event => onChange({ ...criteria, bilingual: event.target.checked })}/><span>双语检索</span></label>
            <label className="sf-check-row"><input type="checkbox" checked={criteria.strictReview} disabled={disabled} onChange={event => onChange({ ...criteria, strictReview: event.target.checked })}/><span>严格书目审核</span></label>
          </div>
          <label className="sf-english-label" htmlFor="sf-english-query">补充英文检索词</label>
          <input id="sf-english-query" className="sf-english-input" value={criteria.englishQuery} maxLength={500} placeholder="如 small object detection" disabled={disabled} onChange={event => onChange({ ...criteria, englishQuery: event.target.value })}/>
        </fieldset>
      </details>
    </div>
    {(catalog?.entries.length ?? 0) > 0 && <details className="sf-legacy-ranking">
      <summary>已有中科院 / JCR 分区目录</summary>
      <div className="sf-legacy-ranking-content">
        <label className="sf-year-label">分区年份<select className="sf-year-select" aria-label="分区数据年份" value={criteria.rankingYear ?? ''} disabled={disabled} onChange={event => onChange({ ...criteria, rankingYear: event.target.value ? Number(event.target.value) : undefined, casQuartiles: [], jcrQuartiles: [] })}>
          <option value="">全部年份</option>{rankingYears.map(year => <option value={year} key={year}>{year}</option>)}
        </select></label>
        {(['cas', 'jcr'] as const).map(system => <fieldset className="sf-ranking-system" key={system}><legend>{system === 'cas' ? '中科院大类' : 'JCR'}</legend>
          <div className="sf-quartile-list">{[1, 2, 3, 4].map(quartile => {
            const field = system === 'cas' ? 'casQuartiles' : 'jcrQuartiles';
            const available = catalog!.entries.some(entry => entry.system === system && entry.quartile === quartile && (criteria.rankingYear === undefined || entry.year === criteria.rankingYear));
            return <label key={quartile} className="sf-quartile-row"><input type="checkbox" aria-label={system === 'cas' ? `中科院 ${quartile}区` : `JCR Q${quartile}`} checked={criteria[field].includes(quartile)} disabled={disabled || !available} onChange={() => onChange({ ...criteria, [field]: toggle(criteria[field], quartile) })}/><span>{system === 'cas' ? `${quartile}区` : `Q${quartile}`}</span></label>;
          })}</div>
        </fieldset>)}
        <button className="sf-button sf-button-secondary" disabled={disabled} onClick={onImport}>更新分区表</button>
        <button className="sf-button sf-button-secondary" disabled={disabled} onClick={onTemplate}>分区模板</button>
      </div>
    </details>}
    <footer className="sf-footer"><span>同组多选取并集，不同组取交集。</span><button className="sf-apply" type="button" disabled={disabled} onClick={onApply}>应用筛选</button></footer>
  </section>;
}
