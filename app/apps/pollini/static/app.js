'use strict';

const BASE = '/pollini';

/* ── Constants ──────────────────────────────────────────── */
const LEVEL_NAMES  = ['assente','molto basso','basso','medio','alto','molto alto'];
const LEVEL_COLORS = ['#9e9e9e','#4caf50','#8bc34a','#ffc107','#ff5722','#f44336'];
const MONTH_NAMES_IT = ['gen','feb','mar','apr','mag','giu','lug','ago','set','ott','nov','dic'];
const YEAR_COLORS = ['#1e88e5','#43a047','#8e24aa','#fb8c00','#00897b','#5c6bc0','#6d4c41','#c2185b'];

const POLLEN_COLORS = {
  graminacee: '#1565c0',
  betulla:    '#6a1b9a',
  assenzio:   '#e65100',
  ulivo:      '#827717',
  ambrosia:   '#b71c1c',
  ontano:     '#00695c',
  platano:    '#558b2f',
  nocciolo:   '#4e342e',
  lanciola:   '#00838f',
};

/* ── Auth ───────────────────────────────────────────────── */
function getKey() { return localStorage.getItem('miniapp_api_key') || ''; }

function showAuthModal() {
  document.getElementById('auth-overlay').classList.add('show');
  setTimeout(() => document.getElementById('auth-input')?.focus(), 100);
}

async function submitKey() {
  const key = document.getElementById('auth-input').value.trim();
  if (!key) return;
  localStorage.setItem('miniapp_api_key', key);
  try {
    await api('/api/settings/');
    document.getElementById('auth-overlay').classList.remove('show');
    document.getElementById('auth-err').textContent = '';
    await bootApp();
  } catch {
    localStorage.removeItem('miniapp_api_key');
    document.getElementById('auth-err').textContent = '❌ Chiave non valida. Riprova.';
  }
}

/* ── State ──────────────────────────────────────────────── */
let chart            = null;
let yearlyChart      = null;
let settings         = { selected_pollens: [], chart_days: 30 };
let allPollenTypes   = [];
let selectedAllergyLevel = null;
const today = fmtDate(new Date());

/* ── Boot ───────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('today-label').textContent = formatDateIT(today);
  document.getElementById('auth-input')?.addEventListener('keyup', e => {
    if (e.key === 'Enter') submitKey();
  });

  bootApp();
});

async function bootApp() {
  try {
    settings       = await api('/api/settings/');
    allPollenTypes = await api('/api/pollen/types');
  } catch (err) {
    if (err.status === 401) { showAuthModal(); return; }
    document.getElementById('status-text').textContent = 'Errore caricamento dati';
    return;
  }
  if (settings.chart_days) {
    const sel = document.getElementById('period-select');
    if ([...sel.options].some(o => parseInt(o.value) === parseInt(settings.chart_days))) {
      sel.value = String(settings.chart_days);
    }
  }
  buildPollenGrid();
  await loadTodayEntry();
  await loadStatus();
  await reloadChart();
}

async function onPeriodChange() {
  const days = parseInt(document.getElementById('period-select').value);
  settings.chart_days = days;
  try {
    await api('/api/settings/', { method: 'PUT', body: { chart_days: days } });
  } catch { /* la selezione resta comunque attiva */ }
  await reloadChart();
}

/* ── Tab navigation ─────────────────────────────────────── */
function showTab(name) {
  document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));
  document.getElementById(`tab-${name}`).classList.add('active');
  document.querySelectorAll('.tab-btn').forEach(btn => {
    if (btn.textContent.trim().toLowerCase().startsWith(name.slice(0,3))) btn.classList.add('active');
  });
}

/* ── Today's entry ──────────────────────────────────────── */
async function loadTodayEntry() {
  const entry = await api(`/api/diary/${today}`);
  if (entry.allergy_level) selectAllergy(entry.allergy_level);
  document.getElementById('anti-toggle').checked = !!entry.antihistamine;
  document.getElementById('notes-field').value   = entry.notes || '';
}

function selectAllergy(val) {
  selectedAllergyLevel = val;
  document.querySelectorAll('#allergy-scale .scale-btn').forEach(btn => {
    btn.classList.toggle('on', parseInt(btn.dataset.v) === val);
  });
}

async function saveTodayEntry() {
  const body = {
    date: today,
    allergy_level: selectedAllergyLevel,
    antihistamine: document.getElementById('anti-toggle').checked,
    notes: document.getElementById('notes-field').value.trim() || null,
  };
  await api('/api/diary/', { method: 'POST', body });
  showMsg('save-msg', '✅ Salvato!');
  await reloadChart();
}

/* ── Status bar ─────────────────────────────────────────── */
async function loadStatus() {
  const s = await api('/api/ha/status');
  const bar = document.getElementById('status-bar');
  bar.className = `status-bar status-${s.status === 'unknown' ? 'grey' : s.color}`;

  const icons = { green: '🟢', yellow: '🟡', red: '🔴', unknown: '⚪' };
  bar.querySelector('.icon').textContent = icons[s.color] || '⚪';
  document.getElementById('status-text').textContent = s.message;

  if (s.period) {
    document.getElementById('status-period').textContent =
      `Finestra: ${formatDateIT(s.period.from)} – ${formatDateIT(s.period.to)}`;
  }
  document.getElementById('last-update').textContent =
    new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

/* ── Chart ──────────────────────────────────────────────── */
async function reloadChart() {
  const days    = parseInt(document.getElementById('period-select').value);
  const toDate  = new Date();
  const fromDate = new Date(); fromDate.setDate(fromDate.getDate() - days + 1);

  const [pollens, diary, allDiary] = await Promise.all([
    api(`/api/pollen/?from_date=${fmtDate(fromDate)}&to_date=${fmtDate(toDate)}`),
    api(`/api/diary/?from_date=${fmtDate(fromDate)}&to_date=${fmtDate(toDate)}`),
    api(`/api/diary/?from_date=1970-01-01&to_date=${today}`),
  ]);

  const dates = buildDateRange(fromDate, toDate);
  const pollenByType = groupByTypeThenDate(pollens);
  const diaryByDate  = Object.fromEntries(diary.map(e => [e.date, e]));

  buildChart(dates, pollenByType, diaryByDate);
  buildStrip(dates, diaryByDate);
  buildLegend();
  buildYearlyChart(allDiary);
}

function buildYearlyChart(entries) {
  const currentYear = parseInt(today.slice(0, 4), 10);
  const withLevel = (entries || []).filter(e => e && e.allergy_level != null);
  const years = [...new Set(withLevel.map(e => parseInt(String(e.date).slice(0, 4), 10)))]
    .filter(y => Number.isFinite(y));

  const labels = [];
  const indexByMonthDay = {};
  const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  for (let m = 1; m <= 12; m++) {
    for (let d = 1; d <= daysInMonth[m - 1]; d++) {
      const md = `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      indexByMonthDay[md] = labels.length;
      labels.push(md);
    }
  }

  const previousYears = years.filter(y => y < currentYear).sort((a, b) => a - b);
  const hasCurrent = years.includes(currentYear);
  const orderedYears = [...previousYears];
  if (hasCurrent) orderedYears.push(currentYear);

  const datasets = orderedYears.map((year) => {
    const isCurrent = year === currentYear;
    const color = isCurrent
      ? '#d32f2f'
      : YEAR_COLORS[previousYears.indexOf(year) % YEAR_COLORS.length];
    const data = new Array(labels.length).fill(null);
    for (const e of withLevel) {
      if (parseInt(String(e.date).slice(0, 4), 10) !== year) continue;
      const idx = indexByMonthDay[String(e.date).slice(5, 10)];
      if (idx !== undefined) data[idx] = e.allergy_level;
    }
    return {
      label: isCurrent ? `${year} (quest'anno)` : String(year),
      data,
      borderColor: color,
      backgroundColor: color,
      borderWidth: isCurrent ? 3 : 2,
      pointRadius: isCurrent ? 3 : 2.5,
      pointHoverRadius: 6,
      pointBackgroundColor: color,
      pointBorderColor: '#fff',
      pointBorderWidth: 1,
      tension: 0.3,
      spanGaps: 7,
      fill: false,
    };
  });

  const note = document.getElementById('yearly-note');
  const wrap = document.getElementById('yearly-chart-wrap');
  if (yearlyChart) {
    yearlyChart.destroy();
    yearlyChart = null;
  }

  if (!datasets.length) {
    if (wrap) wrap.hidden = true;
    if (note) {
      note.hidden = false;
      note.textContent = 'Nessun dato del percepito registrato: compila il diario per vedere il confronto.';
    }
    return;
  }

  if (wrap) wrap.hidden = false;
  if (note) {
    if (!previousYears.length) {
      note.hidden = false;
      note.textContent = `Non ci sono ancora dati di anni precedenti: mostro solo il ${currentYear}.`;
    } else if (!hasCurrent) {
      note.hidden = false;
      note.textContent = `Nessun dato del percepito per il ${currentYear}: mostro gli anni scorsi.`;
    } else {
      note.hidden = true;
      note.textContent = '';
    }
  }

  const ctx = document.getElementById('yearlyChart').getContext('2d');
  yearlyChart = new Chart(ctx, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          labels: { boxWidth: 12, boxHeight: 2, font: { size: 10 }, color: '#555' },
        },
        tooltip: {
          callbacks: {
            title(items) {
              if (!items.length) return '';
              return formatMonthDay(labels[items[0].dataIndex]);
            },
            label(ctx) {
              const v = ctx.raw;
              if (v == null) return null;
              return `${ctx.dataset.label}: ${v}/5 (${LEVEL_NAMES[v] || v})`;
            },
          },
        },
      },
      scales: {
        x: {
          ticks: {
            autoSkip: false,
            maxRotation: 0,
            font: { size: 9 },
            color: '#666',
            callback(value) {
              const label = this.getLabelForValue(value);
              if (!label || !label.endsWith('-01')) return '';
              const m = parseInt(label.slice(0, 2), 10);
              return MONTH_NAMES_IT[m - 1] || label;
            },
          },
          grid: { display: false },
        },
        y: {
          min: 0,
          max: 5,
          ticks: { stepSize: 1, font: { size: 10 }, color: '#666' },
          title: { display: true, text: 'Percepito (1–5)', font: { size: 10 } },
          grid: { color: '#eceff1' },
        },
      },
    },
  });
}

function formatMonthDay(mmdd) {
  const [m, d] = String(mmdd).split('-').map(Number);
  return `${d} ${MONTH_NAMES_IT[m - 1] || ''}`.trim();
}

function buildChart(dates, pollenByType, diaryByDate) {
  const labels   = dates.map(d => d.slice(5));
  const datasets = [];

  for (const pt of settings.selected_pollens) {
    const data = dates.map(d => pollenByType[pt]?.[d] ?? null);
    if (data.every(v => v === null)) continue; // skip types with no data
    const color = POLLEN_COLORS[pt] || '#607d8b';
    datasets.push({
      type: 'line',
      label: pt.charAt(0).toUpperCase() + pt.slice(1),
      data,
      borderColor: color,
      backgroundColor: color + '33',
      borderWidth: 2,
      pointRadius: 3,
      pointHoverRadius: 6,
      fill: false,
      tension: 0.35,
      yAxisID: 'yPollen',
      spanGaps: true,
    });
  }

  datasets.push({
    type: 'bar',
    label: 'Sintomi',
    data: dates.map(d => diaryByDate[d]?.allergy_level ?? null),
    backgroundColor: dates.map(d => {
      const lv = diaryByDate[d]?.allergy_level;
      return lv ? LEVEL_COLORS[lv] + '55' : 'transparent';
    }),
    borderColor: dates.map(d => {
      const lv = diaryByDate[d]?.allergy_level;
      return lv ? LEVEL_COLORS[lv] : 'transparent';
    }),
    borderWidth: 1,
    yAxisID: 'ySyntoms',
  });

  if (chart) chart.destroy();

  const ctx = document.getElementById('pollenChart').getContext('2d');
  chart = new Chart(ctx, {
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label(ctx) {
              if (ctx.dataset.label === 'Sintomi') {
                const v = ctx.raw;
                return v != null ? `Sintomi: ${v}/5` : null;
              }
              const v = ctx.raw;
              return v != null
                ? `${ctx.dataset.label}: ${LEVEL_NAMES[v] || v} (${v})`
                : null;
            },
          },
        },
      },
      scales: {
        x: {
          ticks: { maxRotation: 45, font: { size: 10 }, maxTicksLimit: 12 },
          grid: { display: false },
        },
        yPollen: {
          type: 'linear',
          position: 'left',
          min: 0, max: 5,
          ticks: {
            stepSize: 1,
            font: { size: 10 },
            callback: v => ['as','mb','b','m','a','ma'][v] ?? v,
          },
          title: { display: true, text: 'Pollini', font: { size: 10 } },
        },
        ySyntoms: {
          type: 'linear',
          position: 'right',
          min: 0, max: 5,
          ticks: { stepSize: 1, font: { size: 10 } },
          title: { display: true, text: 'Sintomi', font: { size: 10 } },
          grid: { drawOnChartArea: false },
        },
      },
    },
  });
}

function buildStrip(dates, diaryByDate) {
  const strip = document.getElementById('ind-strip');
  strip.innerHTML = '';
  for (const d of dates) {
    const entry = diaryByDate[d];
    const cell  = document.createElement('div');
    cell.className = 'ind-cell';

    const dot = document.createElement('div');
    dot.className = 'ind-allergy';
    dot.style.background = entry?.allergy_level ? LEVEL_COLORS[entry.allergy_level] : '#e0e0e0';
    dot.title = d + (entry?.allergy_level ? ` — Sintomi: ${entry.allergy_level}/5` : '');

    const anti = document.createElement('div');
    anti.className = 'ind-anti' + (entry?.antihistamine ? ' taken' : '');
    anti.title = entry?.antihistamine ? `${d} — Antistaminico` : '';

    cell.appendChild(dot);
    cell.appendChild(anti);
    strip.appendChild(cell);
  }
}

function buildLegend() {
  const legend = document.getElementById('chart-legend');
  legend.innerHTML = '';
  for (const pt of settings.selected_pollens) {
    const color = POLLEN_COLORS[pt] || '#607d8b';
    legend.insertAdjacentHTML('beforeend',
      `<div class="leg-item"><span class="leg-line" style="background:${color}"></span>${pt.charAt(0).toUpperCase() + pt.slice(1)}</div>`
    );
  }
  legend.insertAdjacentHTML('beforeend',
    `<div class="leg-item"><span class="leg-line" style="background:#e53935"></span>Sintomi</div>
     <div class="leg-item"><span class="leg-dot"  style="background:#1e88e5"></span>Antistaminico</div>`
  );
}

/* ── Pollen grid (settings) ─────────────────────────────── */
function buildPollenGrid() {
  const grid = document.getElementById('pollen-grid');
  grid.innerHTML = '';
  for (const t of allPollenTypes) {
    const checked = settings.selected_pollens.includes(t.key);
    const item    = document.createElement('div');
    item.className = 'pollen-item' + (checked ? ' checked' : '');
    item.dataset.key = t.key;

    const badge = t.manual
      ? `<span style="font-size:.65rem;color:#999;margin-left:4px">(manuale)</span>`
      : '';

    item.innerHTML = `
      <input type="checkbox" id="pt_${t.key}" ${checked ? 'checked' : ''}>
      <label for="pt_${t.key}">${t.label}${badge}</label>`;
    item.querySelector('input').addEventListener('change', () => {
      item.classList.toggle('checked', item.querySelector('input').checked);
    });
    grid.appendChild(item);
  }
}

/* ── Save settings ──────────────────────────────────────── */
async function saveSettings() {
  const selected = Array.from(
    document.querySelectorAll('#pollen-grid input:checked')
  ).map(cb => cb.id.replace('pt_', ''));

  settings.selected_pollens = selected;
  await api('/api/settings/', { method: 'PUT', body: { selected_pollens: selected } });
  showMsg('settings-msg', '✅ Impostazioni salvate!');
  await reloadChart();
  buildLegend();
}

/* ── Refresh pollen data ────────────────────────────────── */
async function refreshData() {
  showMsg('refresh-msg', '⏳ Aggiornamento in corso…');
  try {
    await api('/api/pollen/refresh', { method: 'POST' });
    showMsg('refresh-msg', '✅ Dati aggiornati!');
    await loadStatus();
    await reloadChart();
  } catch {
    showMsg('refresh-msg', '❌ Errore aggiornamento');
  }
}

/* ── Utilities ──────────────────────────────────────────── */
function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateIT(iso) {
  const [y, m, day] = iso.split('-');
  const months = ['gen','feb','mar','apr','mag','giu','lug','ago','set','ott','nov','dic'];
  return `${parseInt(day)} ${months[parseInt(m)-1]} ${y}`;
}

function buildDateRange(from, to) {
  const dates = [];
  const cur = new Date(from);
  while (cur <= to) { dates.push(fmtDate(cur)); cur.setDate(cur.getDate() + 1); }
  return dates;
}

function groupByTypeThenDate(readings) {
  const out = {};
  for (const r of readings) {
    if (!out[r.pollen_type]) out[r.pollen_type] = {};
    out[r.pollen_type][r.date] = r.level;
  }
  return out;
}

class ApiError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

async function api(url, opts = {}) {
  const options = {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': getKey() },
  };
  if (opts.body) options.body = JSON.stringify(opts.body);
  const res = await fetch(BASE + url, options);
  if (!res.ok) throw new ApiError(res.status, `API error ${res.status}`);
  return res.json();
}

function showMsg(id, text, ms = 3000) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  setTimeout(() => { el.textContent = ''; }, ms);
}
