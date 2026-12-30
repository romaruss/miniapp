const REFRESH_MS = 10 * 60 * 1000;
let loading = false;
let lastFetch = 0;
let hasData = false;
let refreshTimer = null;
let outlookSeq = 0;

document.addEventListener('DOMContentLoaded', () => {
  initPwa();
  const btn = document.getElementById('w-refresh');
  if (btn) btn.addEventListener('click', () => locateAndLoad(true));
  locateAndLoad();
  refreshTimer = setInterval(() => locateAndLoad(), REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastFetch > REFRESH_MS) locateAndLoad();
  });
});

function initPwa() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/meteo/sw.js', { scope: '/meteo/' }).catch(() => {});
    });
  }
}

function browserTz() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Rome';
  } catch {
    return 'Europe/Rome';
  }
}

function getApiKey() {
  try {
    return localStorage.getItem('miniapp_api_key') || '';
  } catch {
    return '';
  }
}

async function api(path) {
  const headers = { Accept: 'application/json' };
  const key = getApiKey();
  if (key) headers['X-API-Key'] = key;
  let res;
  try {
    res = await fetch('/meteo/api' + path, { headers, cache: 'no-store' });
  } catch {
    throw new Error('Nessuna connessione');
  }
  let data = null;
  try {
    data = await res.json();
  } catch { /* ignore */ }
  if (!res.ok) {
    let detail = data && data.detail;
    if (typeof detail !== 'string') detail = res.status === 401 ? 'Accesso richiesto' : 'Errore del server';
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }
  return data;
}

function readLastLocation() {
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
        approximate: !!loc.approximate,
      })
    );
  } catch { /* ignore */ }
}

function getBrowserPosition() {
  return new Promise((resolve, reject) => {
    if (!window.isSecureContext || !navigator.geolocation) {
      reject(Object.assign(new Error('geolocalizzazione non disponibile'), { code: 0 }));
      return;
    }
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, Object.assign(new Error('timeout'), { code: 3 })),
      9000
    );
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => finish(resolve, pos),
        (err) => finish(reject, err),
        { enableHighAccuracy: false, timeout: 9000, maximumAge: 300000 }
      );
    } catch (err) {
      finish(reject, err);
    }
  });
}

async function getCurrentLocation() {
  if (window.isSecureContext && navigator.geolocation) {
    try {
      const pos = await getBrowserPosition();
      const lat = pos.coords.latitude;
      const lon = pos.coords.longitude;
      const loc = { name: 'La mia posizione', lat, lon, timezone: browserTz(), approximate: false };
      try {
        const rev = await api(`/reverse?lat=${lat}&lon=${lon}`);
        loc.name = rev.name || rev.display_name || loc.name;
        loc.country = rev.country || null;
        loc.admin1 = rev.admin1 || null;
      } catch (err) {
        if (err.status === 401) throw err;
      }
      return loc;
    } catch (err) {
      if (err.status === 401) throw err;
    }
  }
  try {
    const ip = await api('/locate');
    if (ip && typeof ip.lat === 'number' && typeof ip.lon === 'number') {
      ip.timezone = ip.timezone || browserTz();
      ip.approximate = true;
      return ip;
    }
  } catch (err) {
    if (err.status === 401) throw err;
  }
  const last = readLastLocation();
  if (last) return { ...last, timezone: last.timezone || browserTz() };
  throw new Error('Posizione non disponibile. Apri l\'app MassiMeteo per scegliere una località.');
}

async function locateAndLoad(manual) {
  if (loading) return;
  loading = true;
  const btn = document.getElementById('w-refresh');
  if (btn) btn.classList.add('is-loading');
  if (!hasData) setStatus('Rilevamento della posizione…');
  try {
    const loc = await getCurrentLocation();
    saveLastLocation(loc);
    const params = new URLSearchParams({
      lat: String(loc.lat),
      lon: String(loc.lon),
      tz: loc.timezone || browserTz(),
      name: loc.name || '',
    });
    if (manual) params.set('refresh', 'true');
    const data = await api('/weather?' + params.toString());
    lastFetch = Date.now();
    render(data, loc);
    hasData = true;
    setStatus('');
    loadOutlook(loc);
  } catch (err) {
    if (err.status === 401) {
      const next = encodeURIComponent(location.pathname + location.search);
      location.replace(`/login?next=${next}`);
    } else if (!hasData) {
      setStatus(err.message || 'Impossibile caricare il meteo.', true);
    } else {
      setStatus('Aggiornamento non riuscito: mostro l\'ultimo dato disponibile.', true);
    }
  } finally {
    loading = false;
    if (btn) btn.classList.remove('is-loading');
  }
}

async function loadOutlook(loc) {
  const el = document.getElementById('w-outlook');
  if (!el || !window.MeteoOutlook) return;
  const seq = ++outlookSeq;
  el.hidden = true;
  el.textContent = '';
  try {
    const comment = await window.MeteoOutlook.fetchOutlook(loc);
    if (seq !== outlookSeq) return;
    if (!comment) return;
    el.textContent = comment;
    el.hidden = false;
  } catch (err) {
    if (seq !== outlookSeq) return;
    el.hidden = true;
    el.textContent = '';
  }
}

function setStatus(text, isError) {
  const el = document.getElementById('w-status');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || '';
  el.classList.toggle('error', !!isError);
}

function fmtNum(v) {
  return v == null ? '—' : String(Math.round(v));
}
function fmtTemp(v) {
  return v == null ? '—' : `${Math.round(v)}°`;
}
function fmtPct(v) {
  return v == null ? '—' : `${Math.round(v)}%`;
}
function fmtWind(v) {
  if (v == null) return '—';
  return `${Math.round(v * 10) / 10} km/h`;
}

function dateFromStr(s) {
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}
function dateShort(s) {
  return dateFromStr(s).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }).replace('.', '');
}
function weekdayShort(s) {
  return dateFromStr(s).toLocaleDateString('it-IT', { weekday: 'short' }).replace('.', '');
}
function dayLabel(dateStr, todayStr) {
  if (dateStr === todayStr) return 'Oggi';
  if (todayStr) {
    const t = dateFromStr(todayStr);
    t.setDate(t.getDate() + 1);
    const tomorrow = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    if (dateStr === tomorrow) return 'Domani';
  }
  return weekdayShort(dateStr);
}

function render(data, loc) {
  const cur = data.current || {};
  const cond = cur.condition || {};
  const daily = data.daily || [];
  const todayStr = cur.time ? cur.time.slice(0, 10) : (daily[0] && daily[0].date);
  const today = daily.find((d) => d.date === todayStr) || daily[0] || {};

  document.getElementById('w-today').hidden = false;
  const nameEl = document.getElementById('w-name');
  const subEl = document.getElementById('w-sub');
  nameEl.textContent = (data.location && data.location.name) || loc.name || 'Posizione';
  const placeBits = [];
  if (loc.admin1 && loc.admin1 !== nameEl.textContent) placeBits.push(loc.admin1);
  placeBits.push(loc.approximate ? 'posizione approssimativa (IP)' : 'posizione attuale');
  placeBits.push('auto');
  subEl.textContent = placeBits.join(' · ');

  document.getElementById('w-icon').textContent = cond.icon || '🌡️';
  document.getElementById('w-temp').textContent = fmtNum(cur.temperature);
  document.getElementById('w-desc').textContent = cond.label || '';
  document.getElementById('w-tmax').textContent = fmtTemp(today.temp_max);
  document.getElementById('w-tmin').textContent = fmtTemp(today.temp_min);
  document.getElementById('w-feels').textContent = fmtTemp(cur.feels_like);
  document.getElementById('w-precip').textContent = fmtPct(cur.precip_prob);
  document.getElementById('w-wind').textContent = fmtWind(cur.wind_speed);

  const list = document.getElementById('w-days-list');
  const daysSection = document.getElementById('w-days');
  list.innerHTML = '';
  let next = daily.filter((d) => d.date && d.date > todayStr);
  if (!next.length) next = daily.slice(1);
  next = next.slice(0, 3);
  daysSection.hidden = !next.length;

  for (const d of next) {
    const c = d.condition || {};
    const row = document.createElement('div');
    row.className = 'w-day';

    const day = document.createElement('div');
    day.className = 'd-name';
    day.textContent = dayLabel(d.date, todayStr);
    const date = document.createElement('span');
    date.className = 'd-date';
    date.textContent = dateShort(d.date);
    day.appendChild(date);

    const icon = document.createElement('div');
    icon.className = 'd-icon';
    icon.textContent = c.icon || '🌡️';
    icon.title = c.label || '';

    const desc = document.createElement('div');
    desc.className = 'd-desc';
    desc.textContent = c.label || '';

    const precip = document.createElement('div');
    precip.className = 'd-precip';
    precip.textContent = `💧 ${fmtPct(d.precip_prob)}`;

    const temps = document.createElement('div');
    temps.className = 'd-temps';
    temps.innerHTML = `<span>${fmtTemp(d.temp_max)}</span> <span class="min">${fmtTemp(d.temp_min)}</span>`;

    row.append(day, icon, desc, precip, temps);
    list.appendChild(row);
  }

  const updated = document.getElementById('w-updated');
  if (data.generated_at) {
    const time = new Date(data.generated_at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    updated.textContent = `Aggiornato ${time}`;
  } else {
    updated.textContent = '';
  }
}
