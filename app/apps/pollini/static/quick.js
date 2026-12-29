'use strict';

const BASE = '/pollini';

const LEVEL_NAMES  = ['assente','molto basso','basso','medio','alto','molto alto'];
const LEVEL_COLORS_CSS = ['lv0','lv1','lv2','lv3','lv4','lv5'];

const SEM = {
  green:   { cls: 'sem-green',  icon: '🟢', msg: 'Pollini nella norma' },
  yellow:  { cls: 'sem-yellow', icon: '🟡', msg: 'Pollini medi — attenzione' },
  red:     { cls: 'sem-red',    icon: '🔴', msg: 'Pollini alti — rischio elevato' },
  unknown: { cls: 'sem-grey',   icon: '⚪', msg: 'Dati non disponibili' },
};

const DAY_ICONS = { green: '✅', yellow: '⚠️', red: '❌', unknown: '⚪' };

let selectedAllergyLevel = null;
const today = fmtDate(new Date());

/* ── Boot ─────────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('today-label').textContent = formatDateIT(today);

  await loadAll();

  document.getElementById('auth-input')?.addEventListener('keyup', e => {
    if (e.key === 'Enter') submitKey();
  });
});

async function loadAll() {
  try {
    const [status, entry] = await Promise.all([
      api('/api/ha/daily-status'),
      api(`/api/diary/${today}`),
    ]);
    renderSemaforo(status);
    renderDaysStrip(status.days);
    renderForecast(status);
    loadDiaryEntry(entry);
  } catch (err) {
    if (err.status === 401) { showAuth(); return; }
    const el = document.getElementById('semaforo');
    el.className = 'semaforo sem-grey';
    el.innerHTML = '<span class="sem-icon">⚠️</span><div class="sem-msg">Errore caricamento dati</div>';
  }
}

/* ── Semaforo ─────────────────────────────────────────────── */
function renderSemaforo(status) {
  const el = document.getElementById('semaforo');
  const cfg = SEM[status.overall] || SEM.unknown;
  el.className = `semaforo ${cfg.cls}`;
  el.innerHTML = `
    <span class="sem-icon">${cfg.icon}</span>
    <div class="sem-msg">${cfg.msg}</div>
    <div class="sem-sub">${status.overall_message || ''}</div>
  `;
}

function renderDaysStrip(days) {
  const strip = document.getElementById('days-strip');
  strip.innerHTML = '';
  for (const d of days) {
    const icon = DAY_ICONS[d.color] || '⚪';
    const pill = document.createElement('div');
    pill.className = `day-pill ${d.color || 'unknown'}`;
    pill.innerHTML = `<span class="d-label">${d.label}</span><span class="d-icon">${icon}</span>`;
    strip.appendChild(pill);
  }
}

/* ── Tomorrow forecast ────────────────────────────────────── */
function renderForecast(status) {
  const tomorrowDay = status.days?.find(d => d.label === 'Domani');
  const list = document.getElementById('forecast-list');

  if (!tomorrowDay || !tomorrowDay.data || Object.keys(tomorrowDay.data).length === 0) {
    list.innerHTML = '<p style="color:#9e9e9e;font-size:.85rem">Nessuna previsione disponibile.</p>';
    return;
  }

  // Sort by level descending so highest risk is on top
  const entries = Object.entries(tomorrowDay.data)
    .sort((a, b) => (b[1].level ?? 0) - (a[1].level ?? 0));

  list.innerHTML = '';
  for (const [ptype, info] of entries) {
    const lv    = info.level ?? 0;
    const lvCls = LEVEL_COLORS_CSS[lv] || 'lv0';
    const lvTxt = LEVEL_NAMES[lv] || '—';

    // 5-dot bar
    let dots = '';
    for (let i = 1; i <= 5; i++) {
      dots += `<span class="fc-dot${i <= lv ? ' filled' : ''}"></span>`;
    }

    list.insertAdjacentHTML('beforeend', `
      <div class="forecast-row ${lvCls}">
        <span class="fc-name">${ptype.charAt(0).toUpperCase() + ptype.slice(1)}</span>
        <div class="fc-bar-wrap">
          <div class="fc-bar">${dots}</div>
          <span class="fc-lv-text">${lvTxt}</span>
        </div>
      </div>
    `);
  }
}

/* ── Diary entry ──────────────────────────────────────────── */
function loadDiaryEntry(entry) {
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
  try {
    await api('/api/diary/', { method: 'POST', body });
    showMsg('save-msg', '✅ Salvato!');
  } catch (err) {
    if (err.status === 401) showAuth();
    else showMsg('save-msg', '❌ Errore salvataggio');
  }
}

/* ── Auth ─────────────────────────────────────────────────── */
function getKey() { return localStorage.getItem('miniapp_api_key') || ''; }

function showAuth() {
  document.getElementById('auth-overlay').classList.add('show');
  setTimeout(() => document.getElementById('auth-input')?.focus(), 100);
}

async function submitKey() {
  const key = document.getElementById('auth-input').value.trim();
  if (!key) return;
  localStorage.setItem('miniapp_api_key', key);

  try {
    await api('/api/ha/daily-status');
    document.getElementById('auth-overlay').classList.remove('show');
    document.getElementById('auth-err').textContent = '';
    await loadAll();
  } catch (err) {
    localStorage.removeItem('miniapp_api_key');
    document.getElementById('auth-err').textContent = '❌ Chiave non valida. Riprova.';
  }
}

/* ── Utilities ────────────────────────────────────────────── */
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
