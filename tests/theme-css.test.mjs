import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Features, transform } from 'lightningcss';
import postcss from 'postcss';

const root = path.resolve(import.meta.dirname, '..');
const read = name => fs.readFileSync(path.join(root, 'src', name), 'utf8');
const files = ['themes.css', 'styles.css', ...[
  'AnalysisPages', 'Discovery', 'SearchFilters', 'LiteratureAnalysisPage',
  'PaperPreviewDialog', 'ReadingWorkspace', 'PdfCanvasViewer',
].map(name => `components/${name}.css`)];
const themes = postcss.parse(read('themes.css'));
const modern = ['gray-white', 'dark-blue-gray'];
const shared = ['blue-gray', ...modern];
const all = ['pine', ...shared];
const scope = names => `html:is(${names.map(name => `[data-theme="${name}"]`).join(', ')})`;
const declarations = rule => Object.fromEntries(rule.nodes.filter(n => n.type === 'decl').map(d => [d.prop, d.value]));

// Only include explicit theme scopes, so an omitted token cannot quietly pass by inheriting pine.
function palette(name) {
  const values = {};
  for (const rule of themes.nodes.filter(n => n.type === 'rule')) {
    if (name ? rule.selector.includes(`[data-theme="${name}"]`) : rule.selectors.includes(':root')) {
      Object.assign(values, declarations(rule));
    }
  }
  return values;
}

function resolve(values, key, seen = []) {
  assert.ok(!seen.includes(key), `cyclic color alias ${key}`);
  assert.ok(values[key], `undefined color ${key}`);
  return values[key].replace(/var\((--[\w-]+)\)/g, (_, ref) => resolve(values, ref, [...seen, key]));
}

function luminance(hex) {
  assert.match(hex, /^#(?:[\da-f]{3}|[\da-f]{6})$/i);
  const full = hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1);
  const rgb = full.match(/../g).map(pair => Number.parseInt(pair, 16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
}

function checkContrast(name, foreground, background, minimum = 4.5) {
  const values = palette(name);
  const [a, b] = [foreground, background].map(key => luminance(resolve(values, `--theme-${key}`)));
  const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  assert.ok(ratio >= minimum, `${name} ${foreground} on ${background}: ${ratio.toFixed(2)} < ${minimum}`);
}

// Match whole rules, not a selector in one block followed by a declaration in another.
const sharedRules = [];
themes.walkRules(rule => {
  if (rule.parent.selector === scope(shared)) sharedRules.push(rule);
});
function sharedRule(selector, property, value) {
  const matches = sharedRules.filter(rule => rule.selectors.includes(`& ${selector}`) && property in declarations(rule));
  assert.equal(matches.length > 0, true, `missing ${selector} ${property}`);
  assert.equal(declarations(matches.at(-1))[property], value, `${selector} ${property}`);
}

test('all theme and page styles parse and nested theme selectors compile', () => {
  for (const filename of files) {
    const code = Buffer.from(read(filename));
    const result = transform({ filename, code, include: Features.Nesting, errorRecovery: false });
    assert.deepEqual(result.warnings, [], filename);
    assert.ok(result.code.length, filename);
  }
});

test('pine stays the root fallback and blue-gray retains its own palette and overlays', () => {
  const pine = palette('pine');
  for (const key of Object.keys(pine)) assert.equal(palette()[key], pine[key], key);
  assert.equal(pine['--theme-primary'], '#214638');
  assert.equal(pine['--theme-canvas'], '#f4f3ee');
  assert.equal(pine['--theme-paper'], '#fffefa');
  assert.deepEqual(['success', 'warning', 'error', 'llm'].map(k => pine[`--theme-${k}-ink`]), ['#4e795a', '#996a32', '#a15343', '#4e6d92']);
  const blue = palette('blue-gray');
  for (const [key, value] of Object.entries({
    canvas: '#F3F6F9', paper: '#FFF', surface: '#EDF2F7', 'surface-alt': '#E7EEF5', ink: '#293E52',
    'ink-secondary': '#3B4E60', muted: '#687C8E', line: '#D6E0E9', primary: '#557A9D',
    'primary-hover': '#3E5F7F', 'sidebar-bg': '#CEDCE9', 'sidebar-hover': '#BFCEE0',
    'sidebar-active': '#ADC3D8', selection: '#C9D9E8', 'sidebar-card': 'rgba(255, 255, 255, .32)',
  })) assert.equal(blue[`--theme-${key}`], value, key);
  for (const name of ['pine', 'blue-gray']) assert.ok(!Object.keys(palette(name)).some(k => k.startsWith('--ui-')), name);
});

test('every palette sets a native color scheme and provides complete, resolvable color roles', () => {
  const roles = ['canvas', 'paper', 'surface', 'surface-alt', 'ink', 'ink-secondary', 'muted', 'line',
    'primary', 'primary-hover', 'primary-soft', 'on-primary', 'sidebar-bg', 'focus-ring'];
  for (const name of all) {
    const values = palette(name);
    assert.equal(values['color-scheme'], name === 'dark-blue-gray' ? 'dark' : 'light');
    for (const key of roles) resolve(values, `--theme-${key}`);
    for (const key of Object.keys(values)) resolve(values, key);
    for (const role of ['primary', 'primary-hover']) checkContrast(name, 'on-primary', role);
  }
});

for (const name of modern) {
  test(`${name} uses its own canvas, paper, accent and sidebar and passes key WCAG pairs`, () => {
    const values = palette(name);
    const colors = ['canvas', 'paper', 'primary', 'sidebar-bg', 'line'].map(k => values[`--theme-${k}`].toUpperCase());
    assert.deepEqual(colors, name === 'gray-white'
      ? ['#F4F5F7', '#FFFFFF', '#536171', '#E6E9ED', '#D9DEE5']
      : ['#111923', '#1B2735', '#91B7DC', '#15212E', '#34485E']);
    for (const bg of ['canvas', 'paper', 'surface', 'surface-alt', 'primary-soft']) {
      for (const text of ['ink', 'ink-secondary', 'muted', 'primary', 'primary-hover']) checkContrast(name, text, bg);
      for (const control of ['control-line', 'focus-ring']) checkContrast(name, control, bg, 3);
    }
    for (const bg of ['sidebar-bg', 'sidebar-hover', 'sidebar-active', 'sidebar-card']) {
      checkContrast(name, 'sidebar-ink', bg);
      checkContrast(name, 'sidebar-muted', bg);
      checkContrast(name, 'primary-hover', bg, 3);
    }
    checkContrast(name, 'ink', 'selection');
  });
}

test('state and source pairs are distinct, including backgrounds in dark mode', () => {
  const roles = ['success', 'warning', 'error', 'info', 'llm', 'local', 'edited'];
  for (const name of all) {
    const values = palette(name);
    for (const part of ['ink', 'bg', 'border']) {
      const colors = roles.map(key => resolve(values, `--theme-${key}-${part}`).toLowerCase());
      assert.equal(new Set(colors).size, roles.length, `${name} ${part}`);
    }
    if (modern.includes(name)) for (const role of roles) checkContrast(name, `${role}-ink`, `${role}-bg`);
  }
  for (const [selector, role] of [['.home-source-llm', 'llm'], ['.analysis-page .analysis-source-local', 'local'],
    ['.analysis-page .analysis-activity-failed', 'error'], ['.gap-page .gap-status-chip.is-draft', 'warning']]) {
    sharedRule(selector, 'color', `var(--theme-${role}-ink)`);
  }
});

test('shared chrome covers workspaces, loading, dialogs, legacy records, filters and reader', () => {
  for (const [selector, role] of Object.entries({
    '.sidebar': 'sidebar-bg', '.topbar': 'topbar', '.hydration-screen': 'canvas', '.loading-results': 'surface',
    '.home-shortcut': 'paper', '.research-search-card': 'paper', '.library-paper-card': 'paper',
    '.outline-node': 'paper', '.output-card': 'paper', '.check-empty': 'surface', '.toast': 'paper',
    '.paper-preview-backdrop': 'backdrop', '.paper-preview-dialog': 'preview-bg', '.drawer-backdrop': 'backdrop',
    '.dialog-backdrop': 'backdrop', '.pdf-dialog': 'surface', '.reader-loading': 'surface',
    '.pdf-canvas-viewer': 'pdf-canvas', '.pdf-canvas-toolbar': 'surface', '.pdf-canvas-viewport': 'pdf-viewport',
  })) sharedRule(selector, 'background', `var(--theme-${role})`);
  for (const page of ['.analysis-page', '.gap-page']) sharedRule(page, '--analysis-ink', 'var(--theme-analysis-ink)');
  sharedRule('.sf-filter', '--sf-accent', 'var(--theme-primary)');
  sharedRule('.pdf-canvas-page-controls button:disabled', 'color', 'var(--theme-muted)');
  sharedRule('input:focus-visible', 'outline-color', 'var(--theme-focus-ring)');
  sharedRule('input[type="checkbox"]', 'accent-color', 'var(--theme-primary)');
  for (const rule of sharedRules) {
    for (const value of Object.values(declarations(rule))) assert.doesNotMatch(value, /#[\da-f]{3}|rgba?\(/i, rule.selector);
  }
});

test('project field remains transparent inside the sidebar card with opaque, legible options', () => {
  sharedRule('.workspace-select-card', 'background', 'var(--theme-sidebar-card)');
  sharedRule('.workspace-select-card select', 'background', 'transparent');
  sharedRule('.workspace-select-card select', 'box-shadow', 'none');
  sharedRule('.workspace-select-card option', 'color', 'var(--theme-ink)');
  sharedRule('.workspace-select-card option', 'background', 'var(--theme-paper)');
});

test('pictograms and containers use the accent palette, with distinct strokes on solid actions', () => {
  const icons = sharedRules.filter(rule => rule.selector.endsWith('svg.lucide'));
  const normal = icons.find(rule => !rule.selector.includes('.button-primary'));
  const solid = icons.find(rule => rule.selector.includes('.button-primary'));
  assert.equal(declarations(normal).color, 'var(--theme-primary-hover)');
  assert.equal(declarations(solid).color, 'var(--theme-icon-on-primary)');
  for (const selector of ['.button-primary', '.button-ai', '.analysis-button-primary', '.analysis-button-ai', '.paper-preview-button-primary', '.sf-apply']) {
    assert.ok(solid.selector.includes(selector), selector);
    sharedRule(selector, 'color', 'var(--theme-on-primary)');
    sharedRule(selector, 'background', 'var(--theme-primary)');
  }
  assert.ok(solid.selector.includes('.lap-button-primary'));
  assert.match(read('components/LiteratureAnalysisPage.css'), /\.lap-button-primary\s*\{[^}]*color:\s*var\(--theme-on-primary,/);
  const containers = sharedRules.find(rule => rule.selector.includes('.home-shortcuts-grid .home-shortcut-icon'));
  assert.equal(declarations(containers).background, 'var(--theme-primary-soft)');
  for (const selector of ['.home-library-stats .home-stat-icon', '.issue-card .issue-icon', '.settings-card-icon', '.dialog-file-icon', '.analysis-activity-icon', '.output-icon']) {
    assert.ok(containers.selector.includes(selector), selector);
  }
  for (const name of shared) {
    checkContrast(name, 'primary-hover', 'primary-soft', 3);
    for (const bg of ['primary', 'primary-hover']) checkContrast(name, 'icon-on-primary', bg, 3);
  }
});

test('component fallbacks resolve for both new palettes and keep a literal for legacy themes', () => {
  const palettes = modern.map(palette);
  for (const file of files.slice(1)) {
    postcss.parse(read(file)).walkDecls(decl => {
      for (const [, key, fallback] of decl.value.matchAll(/var\((--ui-[\w-]+)([^)]*)\)/g)) {
        assert.match(fallback, /^,\s*(?:#|rgba?\(|white)/, `${file} ${key}`);
        for (const values of palettes) resolve(values, key);
      }
    });
  }
});

test('PDF pages are painted white and no document, swatch or logo gets filtered or recolored', () => {
  const viewer = read('components/PdfCanvasViewer.css');
  assert.match(read('components/PdfCanvasViewer.tsx'), /\.fillStyle\s*=\s*['"]#fff(?:fff)?['"]/i);
  assert.match(viewer, /\.pdf-canvas-viewport canvas\s*\{[^}]*box-shadow/);
  assert.doesNotMatch(viewer, /(?:^|[;{])\s*(?:filter|mix-blend-mode)\s*:|invert\(/i);
  themes.walkRules(rule => assert.doesNotMatch(rule.selector, /(?:^|[\s,(>])(?:img|canvas|iframe)\b|\.brand-logo|\.settings-theme-swatch/));
});

test('theme overrides change colors only, without layout declarations or important escalation', () => {
  const allowed = new Set(['color', 'color-scheme', 'background', 'background-color', 'border-color',
    'outline-color', 'box-shadow', 'accent-color', 'stroke']);
  themes.walkDecls(decl => {
    assert.ok(decl.prop.startsWith('--') || allowed.has(decl.prop), decl.prop);
    assert.ok(!decl.important, decl.toString());
    assert.doesNotMatch(decl.value, /\b(?:invert|url)\(/i);
  });
});
