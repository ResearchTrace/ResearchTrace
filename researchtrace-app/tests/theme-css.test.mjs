import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const cssFiles = [
  'src/styles.css',
  'src/themes.css',
  'src/components/AnalysisPages.css',
  'src/components/Discovery.css',
  'src/components/SearchFilters.css',
  'src/components/PaperPreviewDialog.css',
  'src/components/PdfCanvasViewer.css',
];

const readCss = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function assertBalancedCss(css, fileName) {
  const source = stripCssComments(css);
  let braces = 0;
  let quote = '';
  let escaped = false;
  for (const character of source) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '{') {
      braces += 1;
    } else if (character === '}') {
      braces -= 1;
      assert.ok(braces >= 0, `${fileName} closes a block before opening it`);
    }
  }
  assert.equal(quote, '', `${fileName} has an unterminated string`);
  assert.equal(braces, 0, `${fileName} has unbalanced braces`);
}

test('theme CSS files exist and have balanced blocks', () => {
  for (const relativePath of cssFiles) {
    assert.equal(fs.existsSync(path.join(root, relativePath)), true, relativePath);
    assertBalancedCss(readCss(relativePath), relativePath);
  }
});

test('blue-gray tokens match the approved palette and pine remains the default', () => {
  const themes = readCss('src/themes.css');
  const requiredBlueGray = {
    '--theme-canvas': '#F3F6F9',
    '--theme-paper': '#FFF',
    '--theme-surface': '#EDF2F7',
    '--theme-surface-alt': '#E7EEF5',
    '--theme-ink': '#293E52',
    '--theme-ink-secondary': '#3B4E60',
    '--theme-muted': '#687C8E',
    '--theme-line': '#D6E0E9',
    '--theme-primary': '#557A9D',
    '--theme-primary-hover': '#3E5F7F',
    '--theme-sidebar-bg': '#CEDCE9',
    '--theme-sidebar-hover': '#BFCEE0',
    '--theme-sidebar-active': '#ADC3D8',
  };

  assert.match(themes, /html\[data-theme="blue-gray"\]\s*\{/);
  for (const [token, value] of Object.entries(requiredBlueGray)) {
    assert.match(themes, new RegExp(`${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*${value.replace('#', '\\#')}`));
  }
  assert.match(themes, /:root,\s*html\[data-theme="pine"\]/);
  assert.match(themes, /--theme-canvas:\s*#f4f3ee/);
  assert.match(themes, /--theme-primary:\s*#214638/);
  assert.match(themes, /--theme-success-ink:\s*#4e795a/);
  assert.match(themes, /--theme-warning-ink:\s*#996a32/);
  assert.match(themes, /--theme-error-ink:\s*#a15343/);
  assert.match(themes, /--theme-llm-ink:\s*#4e6d92/);
});

test('theme selectors cover shared chrome, loading, dialogs, analysis, filters, and PDF controls', () => {
  const themes = readCss('src/themes.css');
  const selectors = [
    '.sidebar',
    '.topbar',
    '.hydration-screen',
    '.loading-results',
    '.reader-loading',
    '.paper-preview-backdrop',
    '.paper-preview-dialog',
    '.dialog-backdrop',
    '.pdf-dialog',
    '.analysis-page',
    '.gap-page',
    '.sf-filter',
    '.pdf-canvas-viewer',
    '.pdf-canvas-toolbar',
    '.pdf-canvas-viewport',
  ];
  for (const selector of selectors) {
    assert.match(themes, new RegExp(`html\\[data-theme="blue-gray"\\][^\\{]*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), selector);
  }
  assert.match(themes, /--analysis-ink:\s*var\(--theme-analysis-ink/);
  assert.match(themes, /--sf-accent:\s*var\(--theme-primary/);
});

test('state and source colors remain semantically separate', () => {
  const themes = readCss('src/themes.css');
  for (const token of [
    '--theme-success-ink', '--theme-success-bg', '--theme-success-border',
    '--theme-warning-ink', '--theme-warning-bg', '--theme-warning-border',
    '--theme-error-ink', '--theme-error-bg', '--theme-error-border',
    '--theme-llm-ink', '--theme-llm-bg', '--theme-llm-border',
    '--theme-local-ink', '--theme-local-bg', '--theme-local-border',
  ]) {
    assert.match(themes, new RegExp(`${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`), token);
  }
  assert.match(themes, /\.home-source-llm[\s\S]*?var\(--theme-llm-ink/);
  assert.match(themes, /\.analysis-source-local[\s\S]*?var\(--theme-local-ink/);
  assert.match(themes, /\.analysis-activity-failed[\s\S]*?var\(--theme-error-ink/);
  assert.match(themes, /\.gap-status-chip\.is-draft[\s\S]*?var\(--theme-warning-ink/);
});

test('PDF canvas pixels are never filtered or inverted', () => {
  const themes = readCss('src/themes.css');
  const viewer = readCss('src/components/PdfCanvasViewer.css');
  assert.doesNotMatch(themes, /(?:^|[;{])\s*filter\s*:/i);
  assert.doesNotMatch(viewer, /(?:^|[;{])\s*filter\s*:/i);
  assert.match(themes, /\.pdf-canvas-viewport\s*\{[\s\S]*?background:\s*var\(--theme-pdf-viewport/);
  assert.match(viewer, /\.pdf-canvas-viewport canvas\{[\s\S]*?box-shadow/);
});

test('blue-gray project selector clears only its inner field background', () => {
  const themes = readCss('src/themes.css');
  const selector = 'html[data-theme="blue-gray"] .workspace-select-card select';
  const rule = themes.split(`${selector} {`)[1]?.split('}')[0];
  assert.ok(rule, 'the project selector has a scoped background override');
  assert.match(rule, /background:\s*transparent\s*;/);
  assert.match(rule, /box-shadow:\s*none\s*;/);
  assert.match(themes, /html\[data-theme="blue-gray"\] \.workspace-select-card option\s*\{[^}]*background:\s*var\(--theme-paper\)/);
});

test('blue-gray pictograms use one palette while primary buttons retain contrast', () => {
  const themes = readCss('src/themes.css');
  const icons = themes.slice(themes.indexOf('/* Interface pictograms'));
  assert.match(icons, /^\/\* Interface pictograms/);
  assert.match(icons, /html\[data-theme="blue-gray"\][^{]+svg\.lucide\s*\{\s*color:\s*var\(--theme-primary-hover\)/);
  for (const selector of ['.home-shortcuts-grid .home-shortcut-icon', '.home-library-stats .home-stat-icon', '.issue-card .issue-icon', '.settings-card-icon', '.dialog-file-icon', '.analysis-activity-icon', '.output-icon']) {
    assert.ok(icons.includes(selector), selector);
  }
  assert.match(icons, /\.button-primary[\s\S]*?svg\.lucide\s*\{\s*color:\s*var\(--theme-primary-soft\)/);
  assert.match(icons, /accent-color:\s*var\(--theme-primary\)/);
  assert.doesNotMatch(icons, /\b(?:img|canvas|iframe)\s*(?:\{|,)/);
  assert.doesNotMatch(icons, /html\[data-theme="pine"\]/);
});

test('theme overrides stay color-only', () => {
  const themes = readCss('src/themes.css');
  const propertyPattern = /(?:^|[;{])\s*([a-z-]+)\s*:/g;
  const forbidden = new Set([
    'display', 'position', 'inset', 'top', 'right', 'bottom', 'left', 'width', 'height',
    'min-width', 'min-height', 'max-width', 'max-height', 'margin', 'padding', 'gap',
    'grid-template-columns', 'grid-template-rows', 'flex', 'flex-direction', 'align-items',
    'justify-content', 'overflow', 'font-size', 'line-height', 'letter-spacing', 'transform',
    'z-index', 'content', 'cursor', 'resize', 'appearance', 'filter',
  ]);
  for (const match of themes.matchAll(propertyPattern)) {
    assert.equal(forbidden.has(match[1]), false, `theme CSS changes layout with ${match[1]}`);
  }
});
