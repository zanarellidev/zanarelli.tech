'use strict';

const $ = (id) => document.getElementById(id);

function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const SECTIONS = {
  tech: ['tech'],
  software: ['software', 'research', 'architecture', 'engineering'],
  cloud: ['cloud', 'infra', 'systems']
};
const REGIONS = new Set(['eua', 'europa', 'global']);
const LABELS = { tech: 'Mercado', software: 'Software e IA', cloud: 'Cloud e infra', saved: 'Salvos' };
// Front page bands: how many stories each shows and which ones get a large cover.
const BANDS = [
  { section: 'software', size: 6, variant: (index) => (index < 2 ? 'big' : 'line') },
  { section: 'cloud', size: 4, variant: () => 'card' },
  { section: 'tech', size: 8, variant: () => 'line' },
];
const PAGE = 20;
const SAVED_KEY = 'zt_saved';
const SAVED_MAX = 200;
const HIGHLIGHT_TTL_MS = 48 * 60 * 60 * 1000;
const HIGHLIGHT_COUNT = 5;
const AUTO_SUMMARY_MIN = 60;

let DATA = { items: [], highlights: [] };
let loaded = false;
let limit = PAGE;
// view: '' is the front page, 'todas' the chronological list of everything.
const state = { section: '', region: '', source: '', q: '', view: '' };
const PARAMS = { section: 'secao', region: 'regiao', source: 'fonte', q: 'q', view: 'ver' };

function safeUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '#';
  } catch { return '#'; }
}
const link = (url, text) =>
  el('a', { href: safeUrl(url), target: '_blank', rel: 'noopener noreferrer', textContent: text });

// published_ts when present, else "YYYY-MM-DD HH:MM UTC".
function publishedAt(item) {
  if (Number.isFinite(item.published_ts)) return new Date(item.published_ts * 1000);
  return new Date(String(item.published_iso || '').replace(' UTC', 'Z').replace(' ', 'T'));
}
function cleanSummary(item) {
  let text = String(item.summary || '').trim();
  // WordPress feeds append "The post <title> appeared first on <site>."
  const footer = text.lastIndexOf('The post ');
  if (footer >= 0 && text.includes('appeared first on', footer)) text = text.slice(0, footer).trim();
  const lower = text.toLowerCase();
  const empty = ['comments', 'comment', 'read more', String(item.title || '').trim().toLowerCase()];
  return empty.includes(lower) ? '' : text;
}
// Curated highlights expire 48 h after highlighted_at.
function isCurrentHighlight(highlight, now = Date.now()) {
  if (!highlight || typeof highlight.highlighted_at !== 'string') return false;
  const highlightedAt = Date.parse(highlight.highlighted_at);
  const age = now - highlightedAt;
  return Number.isFinite(highlightedAt) && age >= 0 && age <= HIGHLIGHT_TTL_MS;
}
function dayLabel(date) {
  if (Number.isNaN(date.getTime())) return 'Sem data';
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(new Date()) - midnight(date)) / 864e5);
  if (days === 0) return 'Hoje';
  if (days === 1) return 'Ontem';
  return date.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
}

/* Saved items live only in this browser. */
function loadSaved() {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]');
    return Array.isArray(list) ? list.filter(it => it && typeof it.url === 'string' && typeof it.title === 'string') : [];
  } catch { return []; }
}
let saved = loadSaved();
const isSaved = (url) => saved.some(it => it.url === url);

function toggleSaved(item) {
  if (isSaved(item.url)) {
    saved = saved.filter(it => it.url !== item.url);
  } else {
    // Keep a copy: the daily feed drops old items.
    const { title, url, source, region, category, summary, published_ts, published_iso } = item;
    saved = [{ title, url, source, region, category, summary, published_ts, published_iso }, ...saved].slice(0, SAVED_MAX);
  }
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(saved)); } catch { /* private mode: kept until reload */ }
}

/* Filters are mirrored in the query string so a view can be shared. */
function readUrl() {
  const params = new URLSearchParams(location.search);
  for (const [key, name] of Object.entries(PARAMS)) state[key] = params.get(name) || '';
  if (state.section !== 'saved' && !Object.hasOwn(SECTIONS, state.section)) state.section = '';
  if (!REGIONS.has(state.region)) state.region = '';
  if (state.view !== 'todas') state.view = '';
}
function writeUrl() {
  const params = new URLSearchParams();
  for (const [key, name] of Object.entries(PARAMS)) if (state[key]) params.set(name, state[key]);
  const query = params.toString();
  history.replaceState(null, '', query ? '?' + query : location.pathname);
}

const inSection = (item, section) => SECTIONS[section].includes(String(item.category || '').toLowerCase());
const sectionOf = (item) => Object.keys(SECTIONS).find(key => inSection(item, key)) || '';

function matches(item) {
  const region = String(item.region || '').toLowerCase();
  const query = state.q.trim().toLowerCase();
  if (SECTIONS[state.section] && !inSection(item, state.section)) return false;
  if (state.region === 'global' && region !== 'global') return false;
  if (state.region && state.region !== 'global' && !region.includes(state.region)) return false;
  if (state.source && item.source !== state.source) return false;
  return !query || `${item.title} ${item.summary} ${item.source}`.toLowerCase().includes(query);
}
const filtered = () => Boolean(state.section || state.region || state.source || state.q.trim() || state.view);

const clock = (date) => (Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }));
function age(date) {
  if (Number.isNaN(date.getTime())) return '';
  const minutes = Math.max(0, Math.round((Date.now() - date) / 60000));
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `há ${hours} h` : `há ${Math.round(hours / 24)} dias`;
}

// Covers are numbered per render so that neighbours differ in style.
let covers = 0;
const THUMB_RE = /^\/assets\/thumbs\/[a-f0-9]+\.(jpg|png|webp)$/;

function frame(url, section, thumb = '', eager = false) {
  const cover = link(url, '');
  cover.className = 'frame';
  cover.tabIndex = -1;
  cover.setAttribute('aria-hidden', 'true');
  const idx = covers++;
  if (typeof thumb === 'string' && THUMB_RE.test(thumb)) {
    const img = el('img', { src: thumb, alt: '', loading: eager ? 'eager' : 'lazy', decoding: 'async' });
    img.addEventListener('error', () => cover.replaceChildren(coverArt(url, section, idx)), { once: true });
    cover.append(img);
    return cover;
  }
  cover.append(coverArt(url, section, idx));
  return cover;
}
const kicker = (section) =>
  (section ? [el('span', { className: 'kicker', textContent: LABELS[section] })] : []);

function renderItem(item, when, variant = 'line') {
  const time = when(publishedAt(item));
  const summary = cleanSummary(item);
  const save = el('button', { type: 'button', className: 'save', textContent: isSaved(item.url) ? 'Salvo' : 'Salvar' });
  save.setAttribute('aria-pressed', String(isSaved(item.url)));
  save.addEventListener('click', () => {
    toggleSaved(item);
    render();
    // The list was rebuilt; keep keyboard focus on the same item.
    [...document.querySelectorAll('.item')].find(a => a.dataset.url === item.url)?.querySelector('.save').focus();
  });
  const section = sectionOf(item);
  const article = el('article', { className: `item ${variant} s-${section || 'software'}` },
    frame(item.url, section, item.thumb),
    el('div', { className: 'text' },
      ...kicker(section),
      el('h3', {}, link(item.url, item.title)),
      ...(summary ? [el('p', { textContent: summary })] : []),
      el('div', { className: 'meta' },
        el('span', { textContent: [item.source, time].filter(Boolean).join(' · ') }),
        save)));
  article.dataset.url = item.url;
  return article;
}

// Without current curation, promote the newest summarized stories: one per
// source, prioritizing real photos and primary technical outlets over aggregators.
function autoHighlights(items) {
  const technical = (item) => Number(inSection(item, 'software') || inSection(item, 'cloud'));
  const hasPhoto = (item) => Number(typeof item.thumb === 'string' && THUMB_RE.test(item.thumb));
  const isPrimary = (item) => Number(item.source !== 'Hacker News' && item.source !== 'Lobste.rs');
  const candidates = items
    .filter(item => cleanSummary(item).length >= AUTO_SUMMARY_MIN && !String(item.region).includes('(DE)'))
    .sort((a, b) =>
      hasPhoto(b) - hasPhoto(a) ||
      isPrimary(b) - isPrimary(a) ||
      technical(b) - technical(a) ||
      (publishedAt(b) - publishedAt(a)) ||
      0
    );
  const bySource = new Map();
  for (const item of candidates) {
    if (!bySource.has(item.source)) bySource.set(item.source, item);
  }
  return [...bySource.values()].map(item =>
    ({ source: item.source, url: item.url, headline: item.title, summary: cleanSummary(item), thumb: item.thumb || '' }));
}

// What the front page features; nothing while a filter or list view is active.
function featured() {
  if (filtered()) return [];
  const current = (DATA.highlights || []).filter(highlight => isCurrentHighlight(highlight));
  return (current.length ? current : autoHighlights(DATA.items || [])).slice(0, HIGHLIGHT_COUNT);
}

function renderHighlight(highlight, variant) {
  const known = (DATA.items || []).find(item => item.url === highlight.url);
  const section = known ? sectionOf(known) : '';
  const thumb = highlight.thumb || known?.thumb || '';
  const impact = variant === 'lead' && highlight.impact
    ? [el('p', { className: 'impact' }, el('strong', { textContent: 'Por que importa ' }), highlight.impact)]
    : [];
  return el('article', { className: `${variant} s-${section || 'software'}` },
    frame(highlight.url, section, thumb, true),
    el('div', { className: 'text' },
      ...(variant === 'lead' ? kicker(section) : []),
      el(variant === 'lead' ? 'h2' : 'h3', {}, link(highlight.url, highlight.headline)),
      ...(variant === 'lead' ? [el('p', { textContent: highlight.summary || '' })] : []),
      ...impact,
      el('span', { className: 'origin', textContent: highlight.source })));
}

function renderHighlights(list) {
  $('highlights').hidden = !list.length;
  if (!list.length) return;
  const [lead, ...rest] = list;
  $('highlights').replaceChildren(
    el('p', { className: 'sr-only', textContent: 'Destaques' }),
    renderHighlight(lead, 'lead'),
    el('div', { className: 'secondary' }, ...rest.map(h => renderHighlight(h, 'card'))));
}

// Front page: one band per section, the rest of each section one click away.
function renderBands(list) {
  return BANDS.flatMap(({ section, size, variant }) => {
    // Unknown categories stay visible in the first band.
    const items = list.filter(item => (sectionOf(item) || 'software') === section);
    if (!items.length) return [];
    const all = el('button', { type: 'button', className: 'band-all', textContent: `Ver tudo de ${LABELS[section]}` });
    all.dataset.section = section;
    return [el('section', { className: `band band-${section}` },
      el('div', { className: 'wrap' },
        el('div', { className: 'band-head' }, el('h2', { textContent: LABELS[section] }), all),
        el('div', { className: 'grid' },
          ...items.slice(0, size).map((item, index) => renderItem(item, age, variant(index))))))];
  });
}

function renderSources() {
  const counts = new Map();
  for (const item of DATA.items || []) counts.set(item.source, (counts.get(item.source) || 0) + 1);
  const sorted = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  $('sourceList').replaceChildren(...sorted.map(([source, count]) => {
    const button = el('button', { type: 'button' },
      el('span', { textContent: source }),
      el('span', { textContent: count }));
    button.dataset.source = source;
    button.setAttribute('aria-pressed', String(source === state.source));
    return el('li', {}, button);
  }));
}

function listTitle(front) {
  if (front) return 'Todas as editorias';
  if (state.q.trim()) return 'Resultados da busca';
  return LABELS[state.section] || state.source || 'Todas as notícias';
}

function renderDays(list) {
  const groups = new Map();
  for (const item of list) {
    const day = dayLabel(publishedAt(item));
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(item);
  }
  return Array.from(groups, ([day, items]) =>
    el('section', { className: 'wrap day' }, el('h2', { textContent: day }), ...items.map(item => renderItem(item, clock))));
}

function renderFeed(featuredUrls) {
  const pool = state.section === 'saved' ? saved : DATA.items || [];
  const list = pool.filter(matches).sort((a, b) => (publishedAt(b) - publishedAt(a)) || 0);
  const front = !filtered() && list.length > 0;
  $('feed').replaceChildren(...(front
    ? renderBands(list.filter(item => !featuredUrls.has(item.url)))
    : renderDays(list.slice(0, limit))));
  $('summary').classList.toggle('front', front);
  renderSources();
  $('listTitle').textContent = listTitle(front);

  const count = `${list.length} ${list.length === 1 ? 'publicação' : 'publicações'}`;
  $('wireCount').textContent = count;
  $('clearBtn').hidden = !filtered();
  if (!list.length) {
    const message = state.section === 'saved' && !saved.length
      ? 'Nada salvo ainda. Use “Salvar” em uma notícia para ler depois; a lista fica neste navegador.'
      : 'Nenhuma publicação encontrada.';
    $('feed').append(el('p', { className: 'wrap empty', textContent: message }));
  }
  $('moreBtn').textContent = front ? 'Ver todas as notícias' : 'Mostrar mais';
  $('moreBtn').hidden = !front && list.length <= limit;
}

function renderControls() {
  document.querySelectorAll('#sectionTabs button').forEach(b => {
    const active = b.dataset.section === state.section;
    b.setAttribute('aria-pressed', String(active));
  });
  $('savedCount').textContent = saved.length || '';
  const sources = [...new Set([...(DATA.items || []), ...saved].map(it => it.source).concat(state.source))]
    .filter(Boolean).sort((a, b) => a.localeCompare(b));
  $('sourceSelect').replaceChildren(
    new Option('Todas as fontes', ''), ...sources.map(s => new Option(s, s)));
  $('sourceSelect').value = state.source;
  $('regionSelect').value = state.region;
  if ($('searchInput').value !== state.q) $('searchInput').value = state.q;
}

function render() {
  renderControls();
  // Saved items work without the feed.
  if (!loaded && state.section !== 'saved') return;
  covers = 0;
  const highlights = featured();
  renderHighlights(highlights);
  renderFeed(new Set(highlights.map(h => h.url)));
}

function update(changes) {
  Object.assign(state, changes);
  limit = PAGE;
  writeUrl();
  render();
}

$('sectionTabs').addEventListener('click', (e) => {
  const button = e.target.closest('button[data-section]');
  if (button) update({ section: button.dataset.section, view: '' });
});
$('regionSelect').addEventListener('change', (e) => update({ region: e.target.value }));
$('sourceSelect').addEventListener('change', (e) => update({ source: e.target.value }));
$('searchInput').addEventListener('input', (e) => update({ q: e.target.value }));
$('clearBtn').addEventListener('click', () => update({ section: '', region: '', source: '', q: '', view: '' }));
$('moreBtn').addEventListener('click', () => {
  if (!filtered()) {
    update({ view: 'todas' });
    window.scrollTo(0, 0);
    return;
  }
  limit += PAGE;
  render();
});
$('sourceList').addEventListener('click', (e) => {
  const button = e.target.closest('button[data-source]');
  if (!button) return;
  const { source } = button.dataset;
  const selected = state.source !== source;
  update({ source: selected ? source : '' });
  if (selected) {
    // The filtered list starts at the top of the page.
    window.scrollTo(0, 0);
    $('clearBtn').focus({ preventScroll: true });
    return;
  }
  // The list was rebuilt; keep keyboard focus on the same source.
  [...$('sourceList').querySelectorAll('button')].find(b => b.dataset.source === source)?.focus();
});
$('feed').addEventListener('click', (e) => {
  const button = e.target.closest('.band-all');
  if (!button) return;
  const { section } = button.dataset;
  update({ section });
  document.querySelector(`#sectionTabs button[data-section="${section}"]`).focus();
  window.scrollTo(0, 0);
});
document.addEventListener('keydown', (e) => {
  const search = $('searchInput');
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
  if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    search.focus();
  } else if (e.key === 'Escape' && document.activeElement === search) {
    update({ q: '' });
    search.blur();
  }
});
// Another tab changed the saved list.
window.addEventListener('storage', (e) => {
  if (e.key === SAVED_KEY) { saved = loadSaved(); render(); }
});

async function load() {
  try {
    const response = await fetch('/data/news.json', { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    DATA = await response.json();
    loaded = true;
    const updated = publishedAt({ published_iso: DATA.updated_at });
    if (!Number.isNaN(updated.getTime())) {
      const when = updated.toLocaleString('pt-BR', { dateStyle: 'long', timeStyle: 'short' });
      const total = Array.isArray(DATA.items) ? DATA.items.length : 0;
      $('updated').textContent = `Atualizado em ${when} · ${total} publicações curadas`;
    }
    render();
  } catch {
    if (state.section !== 'saved') $('wireCount').textContent = 'Não foi possível carregar as notícias. Recarregue a página.';
  }
}

readUrl();
render();
load().catch(() => {});
