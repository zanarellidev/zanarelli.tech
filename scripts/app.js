const $ = (id) => document.getElementById(id);

const CAT_LABEL = {
  tech: 'Mercado & Tech',
  software: 'Software',
  research: 'Pesquisa',
  engineering: 'Engenharia',
  architecture: 'Arquitetura',
  cloud: 'Cloud',
  infra: 'Infraestrutura',
  systems: 'Sistemas'
};

const FILTER_LABEL = {
  all: 'Primeira Página',
  tech: 'Mercado & Big Tech',
  software: 'Software & IA',
  cloud: 'Cloud & Infra',
  eua: 'América do Norte (EUA)',
  europa: 'Europa'
};

let DATA = { items: [], highlights: [] };
let currentFilter = 'all';
let currentSource = '';
let viewMode = 'chrono';
let showAll = false;
const PAGE_LIMIT = 24;
const HIGHLIGHT_TTL_MS = 48 * 60 * 60 * 1000;

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(u) {
  try {
    const parsed = new URL(String(u || ''));
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.href : '#';
  } catch {
    return '#';
  }
}

function cleanSummary(raw, title) {
  const s = (raw || '').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  if (low === 'comments' || low === 'comment' || low === 'read more' || low === (title || '').trim().toLowerCase()) {
    return '';
  }
  return s;
}

function isCurrentHighlight(highlight, now = Date.now()) {
  if (!highlight || typeof highlight.highlighted_at !== 'string') return false;
  const highlightedAt = Date.parse(highlight.highlighted_at);
  const age = now - highlightedAt;
  return Number.isFinite(highlightedAt) && age >= 0 && age <= HIGHLIGHT_TTL_MS;
}

function parseUtcTs(item) {
  if (typeof item.published_ts === 'number' && !Number.isNaN(item.published_ts)) {
    return item.published_ts * 1000;
  }
  const iso = (item.published_iso || '').trim();
  if (!iso) return 0;
  const m = iso.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/);
  if (m) {
    const parsed = Date.parse(`${m[1]}T${m[2]}:00Z`);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function formatTimeLabel(item) {
  const ms = parseUtcTs(item);
  if (!ms) return item.published_iso || '';
  const d = new Date(ms);
  const diffMin = Math.round((Date.now() - ms) / 60000);
  const dateStr = d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', timeZone: 'UTC' }).replace('.', '');
  const timeStr = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  if (diffMin >= 0 && diffMin < 60) return `há ${Math.max(1, diffMin)} min · ${timeStr} UTC`;
  if (diffMin >= 60 && diffMin < 24 * 60) return `há ${Math.floor(diffMin / 60)}h · ${timeStr} UTC`;
  return `${dateStr} · ${timeStr} UTC`;
}

function formatEditionDate() {
  const now = new Date();
  const txt = now.toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
  return txt.charAt(0).toUpperCase() + txt.slice(1);
}

function matchesFilter(item, filter) {
  const region = (item.region || '').toLowerCase();
  const cat = (item.category || '').toLowerCase();
  if (filter === 'all') return true;
  if (filter === 'eua') return region.includes('eua');
  if (filter === 'europa') return region.includes('europa');
  if (filter === 'tech') return cat === 'tech';
  if (filter === 'software') return ['software', 'research', 'architecture', 'engineering'].includes(cat);
  if (filter === 'cloud') return ['cloud', 'infra', 'systems'].includes(cat);
  return true;
}

function setTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('zt_theme', theme);
  $('themeBtn').textContent = theme === 'dark' ? 'Tema: Escuro' : 'Tema: Claro';
  $('themeBtn').setAttribute('aria-pressed', String(theme === 'dark'));
}

(function initTheme() {
  const saved = localStorage.getItem('zt_theme');
  if (saved === 'dark' || saved === 'light') {
    setTheme(saved);
  } else {
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    setTheme(prefersDark ? 'dark' : 'light');
  }
})();

$('themeBtn').addEventListener('click', () => {
  const current = document.documentElement.getAttribute('data-theme');
  setTheme(current === 'dark' ? 'light' : 'dark');
});

function renderFrontPage() {
  const section = $('frontPage');
  const query = ($('searchInput').value || '').trim();
  const list = (DATA.highlights || []).filter(highlight => isCurrentHighlight(highlight));
  const showFront = currentFilter === 'all' && !currentSource && !query && list.length > 0;
  section.classList.toggle('is-hidden', !showFront);
  if (!showFront) return;

  const lead = list[0];
  const sub = list.slice(1, 3);
  const brief = list.slice(3);

  const leftHtml = `
    <div>
      <article class="lead-story">
        <div class="kicker">Destaque do Dia · ${esc(lead.source)}</div>
        <h2><a href="${esc(safeUrl(lead.url))}" target="_blank" rel="noopener noreferrer">${esc(lead.headline)}</a></h2>
        <p class="lead-deck">${esc(lead.summary)}</p>
        ${lead.impact ? `<div class="impact-note"><strong>Por que importa:</strong> ${esc(lead.impact)}</div>` : ''}
      </article>
      ${sub.length ? `
        <div class="sub-stories">
          ${sub.map(h => `
            <article class="sub-story">
              <div class="kicker-muted">${esc(h.source)}</div>
              <h3><a href="${esc(safeUrl(h.url))}" target="_blank" rel="noopener noreferrer">${esc(h.headline)}</a></h3>
              <p>${esc(h.summary)}</p>
              ${h.impact ? `<div class="sub-impact"><strong>Impacto:</strong> ${esc(h.impact)}</div>` : ''}
            </article>
          `).join('')}
        </div>
      ` : ''}
    </div>
  `;

  const rightHtml = `
    <div>
      <div class="brief-head">
        <h2>Em Pauta na Edição</h2>
        <span class="kicker-muted">${brief.length} notas</span>
      </div>
      <ol class="brief-list">
        ${brief.map((h, i) => `
          <li class="brief-item">
            <span class="brief-num">0${i + 1}</span>
            <div>
              <div class="kicker-muted">${esc(h.source)}</div>
              <h3><a href="${esc(safeUrl(h.url))}" target="_blank" rel="noopener noreferrer">${esc(h.headline)}</a></h3>
              <p>${esc(h.summary)}</p>
              ${h.impact ? `<div class="brief-impact">${esc(h.impact)}</div>` : ''}
            </div>
          </li>
        `).join('')}
      </ol>
    </div>
  `;

  $('frontGrid').innerHTML = `${leftHtml}<div class="v-rule" aria-hidden="true"></div>${rightHtml}`;
}

function renderWireItem(it) {
  const sum = cleanSummary(it.summary, it.title);
  const cat = CAT_LABEL[(it.category || '').toLowerCase()] || it.category || 'Tech';
  const corrob = Array.isArray(it.corroborated_by) && it.corroborated_by.length > 1
    ? `<div class="wire-corrob">Corroborado também por: ${esc(it.corroborated_by.filter(s => s !== it.source).join(', '))}</div>`
    : '';
  return `
    <li class="wire-item">
      <div class="wire-meta">
        <div>
          <span class="wire-src">${esc(it.source)}</span>
          <span class="wire-sep">/</span>
          <span>${esc(it.region)}</span>
          <span class="wire-sep">/</span>
          <span>${esc(cat)}</span>
        </div>
        <time class="wire-time" datetime="${esc(it.published_iso || '')}">${esc(formatTimeLabel(it))}</time>
      </div>
      <h3><a href="${esc(safeUrl(it.url))}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a></h3>
      ${sum ? `<p>${esc(sum)}</p>` : ''}
      ${corrob}
    </li>
  `;
}

function regionBucket(item) {
  const r = (item.region || '').toLowerCase();
  if (r.includes('europa') && !r.includes('eua')) return 'Europa';
  if (r.includes('eua') && !r.includes('europa')) return 'América do Norte (EUA)';
  return 'Global & Transatlântico';
}

function renderWire() {
  const q = ($('searchInput').value || '').trim().toLowerCase();
  const items = [...(DATA.items || [])].sort((a, b) => parseUtcTs(b) - parseUtcTs(a));

  const filtered = items.filter(it => {
    if (!matchesFilter(it, currentFilter)) return false;
    if (currentSource && it.source !== currentSource) return false;
    if (!q) return true;
    return (
      (it.title || '').toLowerCase().includes(q) ||
      (it.summary || '').toLowerCase().includes(q) ||
      (it.source || '').toLowerCase().includes(q) ||
      (it.region || '').toLowerCase().includes(q) ||
      (it.category || '').toLowerCase().includes(q)
    );
  });

  $('wireHeading').textContent = currentFilter === 'all' ? 'Radar das Fontes' : FILTER_LABEL[currentFilter];
  $('wireCount').textContent = `${filtered.length} ${filtered.length === 1 ? 'publicação' : 'publicações'}`;

  const activeParts = [];
  if (currentFilter !== 'all') activeParts.push(`Seção: ${FILTER_LABEL[currentFilter]}`);
  if (currentSource) activeParts.push(`Fonte: ${currentSource}`);
  if (q) activeParts.push(`Busca: "${($('searchInput').value || '').trim()}"`);

  const filterBar = $('activeFilterBar');
  if (activeParts.length) {
    $('activeFilterText').textContent = activeParts.join(' · ');
    filterBar.classList.add('show');
  } else {
    filterBar.classList.remove('show');
  }

  const container = $('wireContainer');
  const moreWrap = $('moreWrap');

  if (!filtered.length) {
    container.innerHTML = '<div class="empty-box">Nenhuma publicação encontrada com os filtros atuais.</div>';
    moreWrap.classList.add('is-hidden');
    return;
  }

  if (viewMode === 'region') {
    moreWrap.classList.add('is-hidden');
    const buckets = ['América do Norte (EUA)', 'Europa', 'Global & Transatlântico'];
    const html = buckets.map(bucket => {
      const list = filtered.filter(it => regionBucket(it) === bucket);
      if (!list.length) return '';
      return `
        <div class="wire-group-head">
          <span>${esc(bucket)}</span>
          <span class="wire-count">${list.length}</span>
        </div>
        <ul class="wire-list">${list.map(renderWireItem).join('')}</ul>
      `;
    }).join('');
    container.innerHTML = html;
    return;
  }

  const limit = showAll ? filtered.length : Math.min(PAGE_LIMIT, filtered.length);
  const visible = filtered.slice(0, limit);
  container.innerHTML = `<ul class="wire-list">${visible.map(renderWireItem).join('')}</ul>`;

  if (filtered.length > PAGE_LIMIT && !showAll) {
    moreWrap.classList.remove('is-hidden');
    $('moreBtn').textContent = `Carregar todas (${filtered.length - limit} restantes)`;
  } else {
    moreWrap.classList.add('is-hidden');
  }
}

function renderRail() {
  const items = DATA.items || [];
  const total = items.length || 1;

  const euCount = items.filter(i => (i.region || '').toLowerCase().includes('europa')).length;
  const usCount = items.filter(i => (i.region || '').toLowerCase().includes('eua')).length;
  const globalCount = items.filter(i => (i.region || '').toLowerCase() === 'global').length;

  const distRows = [
    { key: 'eua', label: 'EUA & América do Norte', count: usCount, cls: '' },
    { key: 'europa', label: 'Europa', count: euCount, cls: 'eu' },
    { key: 'all', label: 'Global / Multi-região', count: globalCount, cls: '' }
  ];

  $('regionDist').innerHTML = distRows.map(r => {
    const pct = Math.round((r.count / total) * 100);
    return `
      <li>
        <button class="dist-btn ${r.cls}" data-jump-filter="${r.key}" type="button" aria-pressed="${currentFilter === r.key}">
          <div class="dist-row">
            <span>${esc(r.label)}</span>
            <span>${r.count} (${pct}%)</span>
          </div>
          <div class="bar-track"><progress class="bar-fill" max="100" value="${pct}" aria-hidden="true"></progress></div>
        </button>
      </li>
    `;
  }).join('');

  const srcCounts = {};
  items.forEach(it => {
    srcCounts[it.source] = (srcCounts[it.source] || 0) + 1;
  });
  const sortedSources = Object.entries(srcCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  $('sourcesList').innerHTML = sortedSources.map(([name, count]) => `
    <li>
      <button class="src-btn ${currentSource === name ? 'active' : ''}" data-source="${esc(name)}" type="button" aria-pressed="${currentSource === name}">
        <span class="src-name">${esc(name)}</span>
        <span class="src-meta">${count}</span>
      </button>
    </li>
  `).join('');
}

function syncAll() {
  renderFrontPage();
  renderWire();
  renderRail();
}

$('sectionTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-filter]');
  if (!btn) return;
  document.querySelectorAll('#sectionTabs .sec-btn').forEach(b => {
    const active = b === btn;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  currentFilter = btn.getAttribute('data-filter');
  showAll = false;
  syncAll();
});

$('viewModes').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-mode]');
  if (!btn) return;
  document.querySelectorAll('#viewModes .mode-btn').forEach(b => {
    const active = b === btn;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  viewMode = btn.getAttribute('data-mode');
  renderWire();
});

$('regionDist').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-jump-filter]');
  if (!btn) return;
  const target = btn.getAttribute('data-jump-filter');
  currentFilter = target;
  currentSource = '';
  showAll = false;
  document.querySelectorAll('#sectionTabs .sec-btn').forEach(b => {
    const active = b.getAttribute('data-filter') === target;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  syncAll();
});

$('sourcesList').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-source]');
  if (!btn) return;
  const src = btn.getAttribute('data-source');
  currentSource = currentSource === src ? '' : src;
  showAll = false;
  syncAll();
});

$('moreBtn').addEventListener('click', () => {
  showAll = true;
  renderWire();
});

function clearAllFilters() {
  currentFilter = 'all';
  currentSource = '';
  showAll = false;
  $('searchInput').value = '';
  $('searchClear').classList.add('is-hidden');
  $('searchHint').classList.remove('is-hidden');
  document.querySelectorAll('#sectionTabs .sec-btn').forEach(b => {
    const active = b.getAttribute('data-filter') === 'all';
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  syncAll();
}

$('clearFiltersBtn').addEventListener('click', clearAllFilters);

$('searchInput').addEventListener('input', () => {
  const hasVal = $('searchInput').value.length > 0;
  $('searchClear').classList.toggle('is-hidden', !hasVal);
  $('searchHint').classList.toggle('is-hidden', hasVal);
  showAll = false;
  syncAll();
});

$('searchClear').addEventListener('click', () => {
  $('searchInput').value = '';
  $('searchClear').classList.add('is-hidden');
  $('searchHint').classList.remove('is-hidden');
  syncAll();
  $('searchInput').focus();
});

document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== $('searchInput') && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    $('searchInput').focus();
  } else if (e.key === 'Escape' && document.activeElement === $('searchInput')) {
    $('searchInput').value = '';
    $('searchClear').classList.add('is-hidden');
    $('searchHint').classList.remove('is-hidden');
    $('searchInput').blur();
    syncAll();
  }
});

$('editionDate').innerHTML = `<span class="live-dot"></span>${esc(formatEditionDate())}`;

fetch('/data/news.json', { cache: 'no-store' })
  .then(r => {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  })
  .then(json => {
    DATA = json || { items: [], highlights: [] };
    const ok = json.feeds_ok || 0;
    const total = json.feeds_total || 21;
    $('statusLine').textContent = `${ok}/${total} fontes ativas`;
    $('editionStamp').textContent = `Edição · ${json.updated_at || 'recente'}`;
    syncAll();
  })
  .catch(() => {
    $('statusLine').textContent = 'Falha ao carregar feed';
    $('frontPage').classList.add('is-hidden');
    $('wireContainer').innerHTML = '<div class="empty-box">Não foi possível carregar /data/news.json no momento.</div>';
  });
