'use strict';

const API = '/meteo/api';

const state = {
  settings: null,
  favorites: [],
  location: null,
  weather: null,
  selectedDate: null,
  searchResults: [],
};

let searchTimer = null;
let searchSeq = 0;
let outlookSeq = 0;
let messageTimer = null;
let settingsMsgTimer = null;
let deferredInstallPrompt = null;

/* ── Auth ───────────────────────────────────────────────── */
function getKey() { return localStorage.getItem('miniapp_api_key') || ''; }

function showAuth() {
  const next = encodeURIComponent(location.pathname + location.search);
  location.replace(`/login?next=${next}`);
}

async function syncWidgetToken() {
  try {
    const res = await fetch('/api/auth/token', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data && typeof data.token === 'string' && data.token) {
      localStorage.setItem('miniapp_api_key', data.token);
    }
  } catch {
    /* il token serve solo al widget nativo */
  }
}

async function submitKey() {
  const input = document.getElementById('auth-input');
  const key = input.value.trim();
  if (!key) return;
  localStorage.setItem('miniapp_api_key', key);
  try {
    await api('/settings');
    document.getElementById('auth-overlay').classList.remove('show');
    document.getElementById('auth-err').textContent = '';
    await initApp();
  } catch {
    localStorage.removeItem('miniapp_api_key');
    document.getElementById('auth-err').textContent = '❌ Chiave non valida. Riprova.';
  }
}

/* ── Boot / PWA ─────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  initPwa();
  initApp();
});

function initPwa() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/meteo/sw.js', { scope: '/meteo/' }).catch(() => {});
    });
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const btn = document.getElementById('install-btn');
    if (btn) btn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    const btn = document.getElementById('install-btn');
    if (btn) btn.hidden = true;
  });
}

async function installPwa() {
  if (!deferredInstallPrompt) {
    showMessage(
      'Per installare l\'app usa il menu del browser → "Installa app" / "Aggiungi alla schermata Home".',
      'info',
      6000
    );
    return;
  }
  deferredInstallPrompt.prompt();
  try {
    const choice = await deferredInstallPrompt.userChoice;
    if (choice && choice.outcome === 'accepted') {
      const btn = document.getElementById('install-btn');
      if (btn) btn.hidden = true;
    }
  } catch { /* ignore */ }
  deferredInstallPrompt = null;
}

function bindEvents() {
  const input = document.getElementById('search-input');
  input.addEventListener('input', onSearchInput);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideSearchResults();
      input.blur();
    } else if (e.key === 'Enter' && state.searchResults.length) {
      e.preventDefault();
      const first = state.searchResults[0];
      input.value = first.name;
      selectLocation(first);
    }
  });

  document.addEventListener('click', (e) => {
    const box = document.getElementById('search-box');
    if (box && !box.contains(e.target)) hideSearchResults();
  });

  document.getElementById('auth-input')?.addEventListener('keyup', (e) => {
    if (e.key === 'Enter') submitKey();
  });
}

async function initApp() {
  await syncWidgetToken();
  try {
    const [settings, favorites] = await Promise.all([
      api('/settings'),
      api('/favorites'),
    ]);
    state.settings = settings;
    state.favorites = favorites;
    renderSourceSettings();
    renderFavorites();
    await startLocationFlow(false);
  } catch (err) {
    if (err.status === 401) return;
    showMessage(err.message || 'Errore di avvio', 'error');
  }
}

/* ── Location handling ──────────────────────────────────── */
function browserTz() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Rome';
  } catch {
    return 'Europe/Rome';
  }
}

function useMyLocation() {
  startLocationFlow(true);
}

async function getGeolocationPermission() {
  try {
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      const status = await navigator.permissions.query({ name: 'geolocation' });
      return status.state || 'unknown';
    }
  } catch {
    /* alcuni browser non supportano Permissions API per geolocation */
  }
  return 'unknown';
}

async function startLocationFlow(interactive) {
  if (!window.isSecureContext) {
    const intro =
      'La geolocalizzazione del browser richiede HTTPS (o localhost): uso la posizione approssimativa via IP…';
    if (interactive) {
      await locateByIp(true, intro);
    } else if (!(await locateByIp(false))) {
      await useFallbackLocation();
    }
    return;
  }
  if (!navigator.geolocation) {
    const intro = 'Geolocalizzazione non supportata dal browser: uso la posizione approssimativa via IP…';
    if (interactive) {
      await locateByIp(true, intro);
    } else if (!(await locateByIp(false))) {
      await useFallbackLocation();
    }
    return;
  }

  const permission = await getGeolocationPermission();
  if (permission === 'denied') {
    const fallbackOk = await locateByIp(false);
    if (!fallbackOk) await useFallbackLocation();
    if (interactive) {
      showMessage(
        'Permesso posizione negato. Riattivalo dalle impostazioni del sito (Firefox: lucchetto → Autorizzazioni; Chrome: icona accanto all\'URL → Posizione) e riprova. Intanto uso la posizione approssimativa via IP.',
        'error',
        12000
      );
    }
    return;
  }

  showMessage(
    interactive
      ? '📍 Richiesta posizione al browser… consenti l\'accesso nella finestra di Firefox/Chrome.'
      : '📍 Rilevamento della posizione in corso…',
    'info'
  );
  try {
    navigator.geolocation.getCurrentPosition(
      onGeoSuccess,
      (err) => onGeoError(err, interactive),
      {
        enableHighAccuracy: interactive,
        timeout: interactive ? 20000 : 10000,
        maximumAge: interactive ? 0 : 300000,
      }
    );
  } catch (err) {
    onGeoError(err, interactive);
  }
}

async function locateByIp(interactive, intro) {
  try {
    if (interactive) {
      showMessage(intro || '📍 Rilevamento della posizione approssimativa via IP…', 'info');
    }
    const loc = await api('/locate');
    if (!loc || typeof loc.lat !== 'number' || typeof loc.lon !== 'number') {
      throw new Error('dati posizione non validi');
    }
    loc.timezone = loc.timezone || browserTz();
    await selectLocation(loc);
    if (interactive) {
      showMessage(
        `Posizione approssimativa: ${loc.name}${loc.admin1 ? ', ' + loc.admin1 : ''}. Per quella precisa consenti l'accesso alla posizione.`,
        'info',
        6500
      );
    }
    return true;
  } catch (err) {
    if (err.status === 401) return false;
    return false;
  }
}

async function onGeoSuccess(position) {
  const lat = position.coords.latitude;
  const lon = position.coords.longitude;
  const info = {
    name: 'La mia posizione',
    lat,
    lon,
    timezone: browserTz(),
  };
  try {
    const rev = await api(`/reverse?lat=${lat}&lon=${lon}`);
    info.name = rev.name || rev.display_name || info.name;
    info.country = rev.country || null;
    info.admin1 = rev.admin1 || null;
  } catch {
    /* il meteo funziona anche senza nome della località */
  }
  hideMessage();
  await selectLocation(info);
}

async function onGeoError(err, interactive) {
  const code = err && err.code;
  const reason =
    code === 1 ? 'permesso negato' :
    code === 2 ? 'posizione non disponibile' :
    code === 3 ? 'timeout' : 'errore sconosciuto';
  if (interactive) {
    showMessage(`Geolocalizzazione non riuscita (${reason}). Provo con la posizione approssimativa via IP…`, 'info');
  }
  const deniedHint =
    code === 1
      ? ' Per riattivare il permesso: impostazioni del sito nel browser → Posizione → Consenti (Firefox/Chrome).'
      : ' Per quella precisa consenti l\'accesso alla posizione.';
  const ipOk = await locateByIp(false);
  if (ipOk) {
    if (interactive) {
      const loc = state.location;
      showMessage(
        `Posizione approssimativa rilevata via IP${loc && loc.name ? ': ' + loc.name : ''}.${deniedHint}`,
        'info',
        8500
      );
    }
    return;
  }
  if (interactive) {
    const fallbackOk = await useFallbackLocation();
    if (!fallbackOk) {
      showMessage(
        `Impossibile rilevare la posizione (${reason}).${code === 1 ? ' Riattiva il permesso del sito nel browser.' : ''} Verifica i permessi o cerca una località.`,
        'error',
        9000
      );
    } else {
      showMessage(
        `Geolocalizzazione non disponibile (${reason}): uso l'ultima località salvata.`,
        'info',
        6000
      );
    }
    return;
  }
  await useFallbackLocation();
}

async function useFallbackLocation() {
  const last = getLastLocation();
  if (last) {
    hideMessage();
    await selectLocation(last);
    return true;
  }
  if (state.favorites.length) {
    hideMessage();
    await selectLocation(state.favorites[0]);
    return true;
  }
  showMessage(
    'Posizione non rilevata: cerca una città o scegli un preferito per iniziare.',
    'info'
  );
  return false;
}

function getLastLocation() {
  try {
    const raw = localStorage.getItem('meteo_last_location');
    if (!raw) return null;
    const loc = JSON.parse(raw);
    if (!loc || typeof loc.lat !== 'number' || typeof loc.lon !== 'number') return null;
    return loc;
  } catch {
    return null;
  }
}

function saveLastLocation(loc) {
  try {
    localStorage.setItem(
      'meteo_last_location',
      JSON.stringify({
        name: loc.name,
        lat: loc.lat,
        lon: loc.lon,
        country: loc.country || null,
        admin1: loc.admin1 || null,
        timezone: loc.timezone || browserTz(),
      })
    );
  } catch {
    /* localStorage potrebbe non essere disponibile */
  }
}

async function selectLocation(loc) {
  const lat = Number(loc.lat);
  const lon = Number(loc.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  state.location = {
    name: loc.name || 'Località selezionata',
    lat,
    lon,
    country: loc.country || null,
    admin1: loc.admin1 || null,
    timezone: loc.timezone || browserTz(),
  };
  saveLastLocation(state.location);
  state.selectedDate = null;
  renderFavorites();
  hideSearchResults();
  await loadWeather(state.location, false);
}

function refreshWeather() {
  if (state.location) loadWeather(state.location, true);
}

/* ── Weather ────────────────────────────────────────────── */
async function loadWeather(loc, force) {
  try {
    const params = new URLSearchParams({
      lat: String(loc.lat),
      lon: String(loc.lon),
      tz: loc.timezone || browserTz(),
      name: loc.name || '',
    });
    if (force) params.set('refresh', 'true');
    const data = await api('/weather?' + params.toString());
    state.weather = data;
    renderWeather(data);
    loadOutlook(loc);
  } catch (err) {
    if (err.status === 401) return;
    showMessage(err.message || 'Impossibile caricare il meteo.', 'error');
    if (!state.weather) hideWeatherCards();
  }
}

function hideWeatherCards() {
  outlookSeq++;
  ['current-card', 'outlook-card', 'hourly-card', 'daily-card'].forEach((id) => {
    document.getElementById(id).hidden = true;
  });
  document.getElementById('sources-footer').innerHTML = '';
}

async function loadOutlook(loc) {
  const card = document.getElementById('outlook-card');
  const text = document.getElementById('outlook-text');
  if (!card || !text || !window.MeteoOutlook) return;
  const seq = ++outlookSeq;
  card.hidden = true;
  text.textContent = '';
  try {
    const comment = await window.MeteoOutlook.fetchOutlook(loc);
    if (seq !== outlookSeq) return;
    if (!comment) return;
    text.textContent = comment;
    card.hidden = false;
  } catch (err) {
    if (seq !== outlookSeq) return;
    card.hidden = true;
    text.textContent = '';
  }
}

function renderWeather(data) {
  hideMessage();
  const cur = data.current;
  const loc = state.location;

  document.getElementById('current-card').hidden = false;
  document.getElementById('hourly-card').hidden = false;
  document.getElementById('daily-card').hidden = false;

  document.getElementById('loc-name').textContent = (data.location && data.location.name) || loc.name;
  document.getElementById('loc-coords').textContent =
    `${loc.lat.toFixed(3)}°, ${loc.lon.toFixed(3)}°`;

  if (cur) {
    const cond = cur.condition || {};
    document.getElementById('current-icon').textContent = cond.icon || '🌡️';
    document.getElementById('current-temp').textContent = fmtNum(cur.temperature);
    document.getElementById('current-desc').textContent = cond.label || '';
    document.getElementById('current-feels').textContent = fmtTemp(cur.feels_like);
    document.getElementById('current-precip').textContent = fmtPct(cur.precip_prob);
    document.getElementById('current-humidity').textContent = fmtPct(cur.humidity);
    document.getElementById('current-wind').textContent = fmtWind(cur.wind_speed);
  }

  const todayStr = cur?.time?.slice(0, 10);
  const daily = data.daily || [];
  const today = daily.find((d) => d.date === todayStr) || daily[0];
  document.getElementById('today-max').textContent = fmtTemp(today?.temp_max);
  document.getElementById('today-min').textContent = fmtTemp(today?.temp_min);

  const dates = availableDates(data);
  const todayStrAll = data.current?.time?.slice(0, 10) || (data.hourly || [])[0]?.time?.slice(0, 10);
  if (!dates.includes(state.selectedDate)) {
    state.selectedDate = dates.includes(todayStrAll) ? todayStrAll : (dates[0] || null);
  }

  updateFavButton();
  renderDayTabs(data, dates, todayStrAll);
  renderHourly(data);
  renderDaily(data);
  renderFooter(data);
}

function availableDates(data) {
  const hourlyDates = new Set((data.hourly || []).map((h) => h.time.slice(0, 10)));
  const fromDaily = (data.daily || []).map((d) => d.date).filter((date) => hourlyDates.has(date));
  if (fromDaily.length) return fromDaily;
  return [...hourlyDates].sort();
}

function renderDayTabs(data, dates, todayStr) {
  const tabs = document.getElementById('day-tabs');
  tabs.innerHTML = '';
  const hours = data.hourly || [];
  for (const date of dates) {
    const day = (data.daily || []).find((d) => d.date === date);
    const first = hours.find((h) => h.time.slice(0, 10) === date);
    const cond = day?.condition || first?.condition || {};
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'day-tab' + (date === state.selectedDate ? ' active' : '');
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(date === state.selectedDate));
    btn.dataset.date = date;
    btn.title = cond.label || '';

    const label = document.createElement('span');
    label.className = 'dt-label';
    label.textContent = dayLabel(date, todayStr);

    const dtDate = document.createElement('span');
    dtDate.className = 'dt-date';
    dtDate.textContent = `${cond.icon || ''} ${dateShort(date)}`.trim();

    btn.append(label, dtDate);
    if (day && day.temp_min != null && day.temp_max != null) {
      const dtTemps = document.createElement('span');
      dtTemps.className = 'dt-temps';
      dtTemps.textContent = `${fmtTemp(day.temp_min)} / ${fmtTemp(day.temp_max)}`;
      btn.appendChild(dtTemps);
    }
    btn.addEventListener('click', () => selectDay(date));
    tabs.appendChild(btn);
  }
}

function selectDay(date) {
  if (!state.weather || !date) return;
  state.selectedDate = date;
  const data = state.weather;
  const todayStr = data.current?.time?.slice(0, 10) || (data.hourly || [])[0]?.time?.slice(0, 10);
  renderDayTabs(data, availableDates(data), todayStr);
  renderHourly(data);
}

function renderHourly(data) {
  const container = document.getElementById('hourly-scroll');
  container.innerHTML = '';
  const allHours = data.hourly || [];
  const todayStr = data.current?.time?.slice(0, 10) || allHours[0]?.time?.slice(0, 10);
  const selDate = state.selectedDate || todayStr;
  const list = allHours.filter((h) => h.time.slice(0, 10) === selDate);
  const dayLabelEl = document.getElementById('hourly-day-label');
  const noteEl = document.getElementById('hourly-note');
  if (dayLabelEl) {
    dayLabelEl.textContent = selDate ? `· ${dayLabel(selDate, todayStr)} ${dateShort(selDate)}` : '';
  }
  if (noteEl) {
    const tz = state.location?.timezone || browserTz();
    noteEl.textContent = list.length
      ? `🕒 Orari locali (${tz}) · ${list.length} ore disponibili`
      : '';
  }

  if (!list.length) {
    container.innerHTML = '<p class="muted">Nessun dato orario disponibile per questo giorno.</p>';
    return;
  }

  const firstAllTime = allHours[0]?.time?.slice(0, 13);
  list.forEach((h, idx) => {
    const cond = h.condition || {};
    const isNow = selDate === todayStr && h.time.slice(0, 13) === firstAllTime;
    const card = document.createElement('div');
    card.className = 'hour-card' + (isNow ? ' is-now' : '');
    card.title = `${cond.label || ''} · percepita ${fmtTemp(h.feels_like)} · vento ${fmtWind(h.wind_speed)} · media di ${h.source_count} fonti`;

    const time = document.createElement('div');
    time.className = 'hour-time';
    time.textContent = isNow ? 'Adesso' : h.time.slice(11, 16);

    const icon = document.createElement('div');
    icon.className = 'hour-icon';
    icon.textContent = cond.icon || '🌡️';

    const temp = document.createElement('div');
    temp.className = 'hour-temp';
    temp.textContent = fmtTemp(h.temperature);

    const feels = document.createElement('div');
    feels.className = 'hour-feels';
    feels.textContent = `Percep. ${fmtTemp(h.feels_like)}`;

    const side = document.createElement('div');
    side.className = 'hour-side';

    const precip = document.createElement('div');
    precip.className = 'hour-precip';
    precip.textContent = `💧 ${fmtPct(h.precip_prob)}`;

    const wind = document.createElement('div');
    wind.className = 'hour-wind';
    wind.textContent = `💨 ${fmtWind(h.wind_speed)}`;

    side.append(precip, wind);
    card.append(time, icon, temp, feels, side);
    container.appendChild(card);
  });
}

function renderDaily(data) {
  const container = document.getElementById('daily-list');
  container.innerHTML = '';
  const list = (data.daily || []).slice(0, 15);
  if (!list.length) {
    container.innerHTML = '<p class="muted">Nessuna previsione giornaliera disponibile.</p>';
    return;
  }

  const mins = list.map((d) => d.temp_min).filter((v) => v != null);
  const maxs = list.map((d) => d.temp_max).filter((v) => v != null);
  const allMin = mins.length ? Math.min(...mins) : 0;
  const allMax = maxs.length ? Math.max(...maxs) : 0;
  const spanAll = allMax - allMin;
  const todayStr = data.current?.time?.slice(0, 10);
  const providers = (state.settings && state.settings.providers) || [];
  const labelMap = Object.fromEntries(providers.map((p) => [p.key, p.label]));

  for (const d of list) {
    const cond = d.condition || {};
    const row = document.createElement('div');
    row.className = 'daily-row';
    row.dataset.date = d.date;

    const dayEl = document.createElement('div');
    dayEl.className = 'daily-day';
    const label = todayStr ? dayLabel(d.date, todayStr) : weekdayShort(d.date);
    dayEl.textContent = label;
    const dateEl = document.createElement('span');
    dateEl.className = 'daily-date';
    dateEl.textContent = dateShort(d.date);
    dayEl.appendChild(dateEl);

    const iconEl = document.createElement('div');
    iconEl.className = 'daily-icon';
    iconEl.textContent = cond.icon || '🌡️';
    iconEl.title = cond.label || '';

    const descEl = document.createElement('div');
    descEl.className = 'daily-desc';
    descEl.textContent = cond.label || '';

    const precipEl = document.createElement('div');
    precipEl.className = 'daily-precip';
    precipEl.textContent = `💧 ${fmtPct(d.precip_prob)}`;

    const tempsEl = document.createElement('div');
    tempsEl.className = 'daily-temps';

    const minEl = document.createElement('span');
    minEl.className = 'min';
    minEl.textContent = fmtTemp(d.temp_min);

    const range = document.createElement('span');
    range.className = 'range-bar';
    const fill = document.createElement('span');
    if (spanAll > 0 && d.temp_min != null && d.temp_max != null) {
      const left = ((d.temp_min - allMin) / spanAll) * 100;
      const width = Math.max(6, ((d.temp_max - d.temp_min) / spanAll) * 100);
      fill.style.left = `${Math.min(94, left)}%`;
      fill.style.width = `${Math.min(100 - Math.min(94, left), width)}%`;
    } else {
      fill.style.left = '0%';
      fill.style.width = '100%';
    }
    range.appendChild(fill);

    const maxEl = document.createElement('span');
    maxEl.className = 'max';
    maxEl.textContent = fmtTemp(d.temp_max);

    tempsEl.append(minEl, range, maxEl);
    row.append(dayEl, iconEl, descEl, precipEl, tempsEl);

    if (typeof d.reliability === 'number' && Number.isFinite(d.reliability)) {
      const score = Math.max(0, Math.min(100, Math.round(d.reliability)));
      const level = score >= 80 ? 'high' : score >= 60 ? 'medium' : 'low';
      const sourceKeys = Array.isArray(d.sources) ? d.sources : [];
      const count = sourceKeys.length || d.source_count || 0;
      const unit = count === 1 ? 'fonte' : 'fonti';
      const names = sourceKeys.map((key) => labelMap[key] || key).join(', ');
      const relEl = document.createElement('div');
      relEl.className = `daily-reliability ${level}`;
      relEl.textContent = `Affid. ${score}% · ${count} ${unit}`;
      relEl.title = `Affidabilità stimata dall'accordo tra ${count} ${unit}${names ? `: ${names}` : ''}`;
      row.appendChild(relEl);
    }

    container.appendChild(row);
  }
}

function renderFooter(data) {
  const footer = document.getElementById('sources-footer');
  const providers = (state.settings && state.settings.providers) || [];
  const labelMap = Object.fromEntries(providers.map((p) => [p.key, p.label]));
  const sources = data.sources || {};
  const active = sources.active || [];
  const names = active.map((k) => labelMap[k] || k).join(', ');
  const total = (sources.enabled || active).length;

  let html = `Media di ${active.length}/${total} fonti attive: ${esc(names)}`;
  const time = new Date(data.generated_at).toLocaleTimeString('it-IT', {
    hour: '2-digit',
    minute: '2-digit',
  });
  html += ` · Aggiornato alle ${time}`;

  const errors = sources.errors || {};
  const errorKeys = Object.keys(errors);
  if (errorKeys.length) {
    const errText = errorKeys
      .map((k) => `${labelMap[k] || k} (${errors[k]})`)
      .join('; ');
    html += `<span class="warn">⚠️ Fonti non disponibili: ${esc(errText)}</span>`;
  }
  footer.innerHTML = html;
}

function updateFavButton() {
  const btn = document.getElementById('fav-btn');
  if (!btn) return;
  const fav = !!state.location && isFavorite(state.location);
  btn.textContent = fav ? '★' : '☆';
  btn.classList.toggle('is-fav', fav);
  btn.title = fav ? 'Rimuovi dai preferiti' : 'Salva nei preferiti';
}

/* ── Favorites ──────────────────────────────────────────── */
function favId(lat, lon) {
  return `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
}

function isFavorite(loc) {
  const id = favId(loc.lat, loc.lon);
  return state.favorites.some((f) => f.id === id || favId(f.lat, f.lon) === id);
}

function renderFavorites() {
  const el = document.getElementById('favorites');
  el.innerHTML = '';
  if (!state.favorites.length) {
    const span = document.createElement('span');
    span.className = 'fav-empty';
    span.textContent = 'Nessuno — cerca una località e tocca ☆';
    el.appendChild(span);
    updateFavButton();
    return;
  }
  const currentId = state.location ? favId(state.location.lat, state.location.lon) : null;
  for (const fav of state.favorites) {
    const chip = document.createElement('div');
    chip.className = 'fav-chip' + (fav.id === currentId ? ' active' : '');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fav-select';
    btn.textContent = '📍 ' + fav.name;
    btn.title = [fav.name, fav.admin1, fav.country].filter(Boolean).join(', ');
    btn.addEventListener('click', () => selectLocation(fav));

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'fav-remove';
    rm.textContent = '×';
    rm.title = 'Rimuovi preferito';
    rm.addEventListener('click', (e) => {
      e.stopPropagation();
      removeFavorite(fav.id);
    });

    chip.append(btn, rm);
    el.appendChild(chip);
  }
  updateFavButton();
}

async function toggleFavorite() {
  if (!state.location) return;
  try {
    if (isFavorite(state.location)) {
      const id = favId(state.location.lat, state.location.lon);
      const fav = state.favorites.find((f) => f.id === id || favId(f.lat, f.lon) === id);
      if (fav) await removeFavorite(fav.id);
      return;
    }
    const body = {
      name: state.location.name || 'Località',
      lat: state.location.lat,
      lon: state.location.lon,
      country: state.location.country || null,
      admin1: state.location.admin1 || null,
      timezone: state.location.timezone || browserTz(),
    };
    state.favorites = await api('/favorites', { method: 'POST', body });
    renderFavorites();
    showMessage('⭐ Aggiunto ai preferiti', 'success', 2500);
  } catch (err) {
    if (err.status !== 401) showMessage(err.message || 'Errore preferiti', 'error');
  }
}

async function removeFavorite(id) {
  try {
    state.favorites = await api('/favorites/' + encodeURIComponent(id), { method: 'DELETE' });
    renderFavorites();
    showMessage('Preferito rimosso', 'success', 2000);
  } catch (err) {
    if (err.status !== 401) showMessage(err.message || 'Errore preferiti', 'error');
  }
}

/* ── Search geocoding ───────────────────────────────────── */
function onSearchInput(e) {
  const q = e.target.value.trim();
  clearTimeout(searchTimer);
  if (q.length < 2) {
    state.searchResults = [];
    hideSearchResults();
    return;
  }
  state.searchResults = [];
  showSearchResultsMessage('Ricerca in corso…');
  searchTimer = setTimeout(async () => {
    const seq = ++searchSeq;
    try {
      const results = await api('/geocode?q=' + encodeURIComponent(q));
      if (seq !== searchSeq) return;
      state.searchResults = results;
      renderSearchResults(results);
    } catch (err) {
      if (seq !== searchSeq) return;
      if (err.status !== 401) {
        state.searchResults = [];
        showSearchResultsMessage(err.message || 'Ricerca non disponibile');
      }
    }
  }, 300);
}

function showSearchResultsMessage(text) {
  const box = document.getElementById('search-results');
  box.hidden = false;
  box.innerHTML = '';
  const div = document.createElement('div');
  div.className = 'search-empty';
  div.textContent = text;
  box.appendChild(div);
}

function renderSearchResults(results) {
  const box = document.getElementById('search-results');
  box.hidden = false;
  box.innerHTML = '';
  if (!results.length) {
    showSearchResultsMessage('Nessun risultato');
    return;
  }
  for (const r of results) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-result';

    const name = document.createElement('span');
    name.className = 'sr-name';
    name.textContent = r.name;

    const meta = document.createElement('span');
    meta.className = 'sr-meta';
    meta.textContent = [r.admin1, r.country].filter(Boolean).join(', ');

    btn.append(name, meta);
    btn.addEventListener('click', () => {
      document.getElementById('search-input').value = r.name;
      selectLocation(r);
    });
    box.appendChild(btn);
  }
}

function hideSearchResults() {
  state.searchResults = [];
  const box = document.getElementById('search-results');
  if (!box) return;
  box.hidden = true;
  box.innerHTML = '';
}

/* ── Settings ───────────────────────────────────────────── */
function renderSourceSettings() {
  const list = document.getElementById('sources-list');
  list.innerHTML = '';
  const providers = (state.settings && state.settings.providers) || [];
  for (const p of providers) {
    const item = document.createElement('label');
    item.className = 'source-item';
    item.htmlFor = 'src_' + p.key;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = 'src_' + p.key;
    cb.dataset.source = p.key;
    cb.checked = !!p.enabled;

    const text = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'source-label';
    title.textContent = p.label;
    const desc = document.createElement('div');
    desc.className = 'source-desc';
    desc.textContent = p.description;
    text.append(title, desc);

    item.append(cb, text);
    list.appendChild(item);
  }
}

async function saveSettings() {
  const sources = {};
  document.querySelectorAll('#sources-list input[data-source]').forEach((cb) => {
    sources[cb.dataset.source] = cb.checked;
  });
  if (!Object.values(sources).some(Boolean)) {
    showSettingsMsg('⚠️ Abilita almeno una fonte meteo', true);
    return;
  }
  try {
    const res = await api('/settings', { method: 'PUT', body: { sources } });
    state.settings = res;
    renderSourceSettings();
    showSettingsMsg('✅ Impostazioni salvate');
    if (state.location) await loadWeather(state.location, true);
  } catch (err) {
    if (err.status !== 401) showSettingsMsg('❌ ' + (err.message || 'Errore salvataggio'), true);
  }
}

function showSettingsMsg(text, isError) {
  const el = document.getElementById('settings-msg');
  el.textContent = text;
  el.style.color = isError ? 'var(--red)' : 'var(--green)';
  clearTimeout(settingsMsgTimer);
  settingsMsgTimer = setTimeout(() => { el.textContent = ''; }, 3000);
}

/* ── UI helpers ─────────────────────────────────────────── */
function showTab(name) {
  document.querySelectorAll('.tab-content').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('.tab-btn').forEach((el) => el.classList.remove('active'));
  document.getElementById('tab-' + name)?.classList.add('active');
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    if (btn.dataset.tab === name) btn.classList.add('active');
  });
}

function showMessage(text, type, autoHideMs) {
  const el = document.getElementById('message');
  el.hidden = false;
  el.className = 'message' + (type === 'error' ? ' error' : type === 'success' ? ' success' : '');
  el.textContent = text;
  clearTimeout(messageTimer);
  if (autoHideMs) {
    messageTimer = setTimeout(() => { el.hidden = true; }, autoHideMs);
  }
}

function hideMessage() {
  const el = document.getElementById('message');
  if (el) el.hidden = true;
  clearTimeout(messageTimer);
}

function fmtNum(value) {
  if (value === null || value === undefined) return '--';
  const n = Number(value);
  if (!Number.isFinite(n)) return '--';
  return String(Math.round(n));
}

function fmtTemp(value) {
  const n = fmtNum(value);
  return n === '--' ? '--' : `${n}°`;
}

function fmtPct(value) {
  if (value === null || value === undefined) return '--';
  const n = Number(value);
  if (!Number.isFinite(n)) return '--';
  return `${Math.round(n)}%`;
}

function fmtWind(value) {
  if (value === null || value === undefined) return '--';
  const n = Number(value);
  if (!Number.isFinite(n)) return '--';
  return `${Math.round(n)} km/h`;
}

function dateFromStr(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function fmtDateLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dayLabel(dateStr, todayStr) {
  if (dateStr === todayStr) return 'Oggi';
  if (todayStr) {
    const tomorrow = dateFromStr(todayStr);
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (dateStr === fmtDateLocal(tomorrow)) return 'Domani';
  }
  return weekdayShort(dateStr);
}

function weekdayShort(dateStr) {
  return dateFromStr(dateStr)
    .toLocaleDateString('it-IT', { weekday: 'short' })
    .replace('.', '');
}

function dateShort(dateStr) {
  return dateFromStr(dateStr)
    .toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })
    .replace('.', '');
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(path, opts = {}) {
  const options = {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': getKey(),
    },
  };
  if (opts.body !== undefined) options.body = JSON.stringify(opts.body);
  const res = await fetch(API + path, options);
  if (res.status === 401) {
    showAuth();
    throw new ApiError(401, 'Autenticazione richiesta');
  }
  if (!res.ok) {
    let detail = '';
    try {
      const data = await res.json();
      detail = data.detail || data.message || '';
    } catch { /* ignore */ }
    throw new ApiError(res.status, detail || `Errore ${res.status}`);
  }
  return res.json();
}
