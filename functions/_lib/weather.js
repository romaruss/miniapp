const SOURCE_KEYS = ['open_meteo', 'metno', 'wttr'];
const DEFAULT_SOURCES = { open_meteo: true, metno: true, wttr: true };
const DEFAULT_TZ = 'Europe/Rome';
const DEFAULT_CACHE_TTL = 600;
const DEFAULT_BACKEND = 'https://miniapp.romaruss.freeddns.org';
const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';
const METNO_URL = 'https://api.met.no/weatherapi/locationforecast/2.0/compact';
const USER_AGENT = 'miniapp-weather/1.0 (https://github.com/romaruss/miniapp)';

const WMO_CONDITIONS = {
  0: ['Sereno', '☀️'],
  1: ['Prevalentemente sereno', '🌤️'],
  2: ['Parzialmente nuvoloso', '⛅'],
  3: ['Coperto', '☁️'],
  45: ['Nebbia', '🌫️'],
  48: ['Nebbia con brina', '🌫️'],
  51: ['Pioggerellina debole', '🌦️'],
  53: ['Pioggerellina moderata', '🌦️'],
  55: ['Pioggerellina intensa', '🌦️'],
  56: ['Pioggerellina gelata', '🌧️'],
  57: ['Pioggerellina gelata intensa', '🌧️'],
  61: ['Pioggia debole', '🌦️'],
  63: ['Pioggia moderata', '🌧️'],
  65: ['Pioggia forte', '🌧️'],
  66: ['Pioggia gelata debole', '🌧️'],
  67: ['Pioggia gelata forte', '🌧️'],
  71: ['Neve debole', '🌨️'],
  73: ['Neve moderata', '🌨️'],
  75: ['Neve forte', '❄️'],
  77: ['Granelli di neve', '🌨️'],
  80: ['Rovesci deboli', '🌦️'],
  81: ['Rovesci moderati', '🌧️'],
  82: ['Rovesci forti', '🌧️'],
  85: ['Rovesci di neve deboli', '🌨️'],
  86: ['Rovesci di neve forti', '❄️'],
  95: ['Temporale', '⛈️'],
  96: ['Temporale con grandine', '⛈️'],
  99: ['Temporale con grandine forte', '⛈️'],
};

const METNO_SYMBOL_MAP = {
  clearsky: 0,
  fair: 1,
  partlycloudy: 2,
  cloudy: 3,
  fog: 45,
  lightrain: 61,
  lightrainshowers: 80,
  rain: 63,
  rainshowers: 81,
  heavyrain: 65,
  heavyrainshowers: 82,
  lightsleet: 66,
  lightsleetshowers: 66,
  sleet: 66,
  sleetshowers: 66,
  heavysleet: 67,
  heavysleetshowers: 67,
  lightsnow: 71,
  lightsnowshowers: 85,
  snow: 73,
  snowshowers: 85,
  heavysnow: 75,
  heavysnowshowers: 86,
  rainandthunder: 95,
  rainshowersandthunder: 95,
  sleetandthunder: 95,
  sleetshowersandthunder: 95,
  snowandthunder: 95,
  snowshowersandthunder: 95,
};

const WWO_CODE_MAP = {
  113: 0,
  116: 2,
  119: 3,
  122: 3,
  143: 45,
  176: 61,
  179: 71,
  182: 66,
  185: 66,
  200: 95,
  227: 75,
  230: 75,
  248: 45,
  260: 45,
  263: 61,
  266: 61,
  281: 66,
  284: 67,
  293: 61,
  296: 61,
  299: 63,
  302: 63,
  305: 65,
  308: 65,
  311: 67,
  314: 67,
  317: 66,
  320: 71,
  323: 71,
  326: 73,
  329: 73,
  332: 75,
  335: 75,
  338: 75,
  350: 66,
  353: 61,
  356: 63,
  359: 65,
  362: 66,
  365: 67,
  368: 71,
  371: 75,
  374: 66,
  377: 66,
  386: 95,
  389: 95,
  392: 95,
  395: 95,
};

const memoryCache = new Map();

function pad2(value) {
  return String(value).padStart(2, '0');
}

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round(value, digits = 1) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function avg(values, digits = 1) {
  const nums = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (!nums.length) return null;
  return round(nums.reduce((sum, value) => sum + value, 0) / nums.length, digits);
}

function modeInt(values) {
  const counts = new Map();
  let best = null;
  let bestCount = 0;
  for (const value of values) {
    const n = num(value);
    if (n === null) continue;
    const key = Math.trunc(n);
    const count = (counts.get(key) || 0) + 1;
    counts.set(key, count);
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return best;
}

function conditionForCode(code) {
  if (code === null || code === undefined) {
    return { code: null, label: 'N/D', icon: '🌡️' };
  }
  const entry = WMO_CONDITIONS[Math.trunc(code)] || ['Variabile', '🌤️'];
  return { code: Math.trunc(code), label: entry[0], icon: entry[1] };
}

function resolveTimezone(tzName) {
  const candidate = String(tzName || '').trim() || DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return DEFAULT_TZ;
  }
}

function zonedParts(date, tz) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const map = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function dateStringFromParts(parts) {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function dateStringInTz(date, tz) {
  return dateStringFromParts(zonedParts(date, tz));
}

function hourKeyFromParts(parts) {
  return `${dateStringFromParts(parts)}T${pad2(parts.hour)}:00`;
}

function hourKeyInTz(date, tz) {
  return hourKeyFromParts(zonedParts(date, tz));
}

function hourKeyFromUtcMs(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:00`;
}

function localHourKeys(tz, hours, now = new Date()) {
  const p = zonedParts(now, tz);
  const base = Date.UTC(p.year, p.month - 1, p.day, p.hour, 0, 0);
  const keys = [];
  for (let i = 0; i < hours; i += 1) {
    keys.push(hourKeyFromUtcMs(base + i * 3600000));
  }
  return keys;
}

function formatIsoWithOffset(now, tz) {
  const p = zonedParts(now, tz);
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offsetMinutes = Math.round((localAsUtc - now.getTime()) / 60000);
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${dateStringFromParts(p)}T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, options = {}, timeoutMs = 15000) {
  const response = await fetchWithTimeout(url, options, timeoutMs);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

function metnoBaseSymbol(symbol) {
  return String(symbol || '')
    .replace('_day', '')
    .replace('_night', '')
    .replace('_polartwilight', '')
    .toLowerCase();
}

function codeFromMetnoSymbol(symbol) {
  if (!symbol) return null;
  const base = metnoBaseSymbol(symbol);
  if (Object.prototype.hasOwnProperty.call(METNO_SYMBOL_MAP, base)) {
    return METNO_SYMBOL_MAP[base];
  }
  if (base.includes('thunder')) return 95;
  if (base.includes('heavysnow')) return 75;
  if (base.includes('snow')) return 73;
  if (base.includes('heavysleet')) return 67;
  if (base.includes('sleet')) return 66;
  if (base.includes('heavyrain')) return 65;
  if (base.includes('lightrain')) return 61;
  if (base.includes('rain')) return 63;
  if (base.includes('fog')) return 45;
  if (base.includes('cloudy')) return 3;
  if (base.includes('partlycloudy')) return 2;
  if (base.includes('fair')) return 1;
  if (base.includes('clearsky')) return 0;
  return null;
}

function precipProbFromMetno(symbol, amount) {
  if (symbol) {
    const base = metnoBaseSymbol(symbol);
    if (base.includes('thunder')) return 85.0;
    if (base.includes('heavy')) return 80.0;
    if (base.includes('shower')) return 60.0;
    if (base.includes('light')) return 40.0;
    if (base.includes('rain') || base.includes('sleet') || base.includes('snow')) return 65.0;
    if (base.includes('fog')) return 10.0;
    if (base.includes('cloudy')) return 15.0;
    if (base.includes('partlycloudy')) return 8.0;
    if (base.includes('fair')) return 3.0;
    if (base.includes('clearsky')) return 0.0;
  }
  if (amount !== null && amount > 0) {
    return Math.min(90.0, 25.0 + amount * 25.0);
  }
  return null;
}

function codeFromWwo(code) {
  if (code === null || code === undefined) return null;
  const value = Math.trunc(code);
  if (Object.prototype.hasOwnProperty.call(WWO_CODE_MAP, value)) return WWO_CODE_MAP[value];
  if (value === 113) return 0;
  if (value >= 116 && value <= 122) return 2;
  if (value >= 176 && value <= 185) return 61;
  if (value >= 200 && value <= 230) return value === 227 || value === 230 ? 75 : 95;
  if (value >= 248 && value <= 260) return 45;
  if (value >= 263 && value <= 296) return 61;
  if (value >= 299 && value <= 308) return 63;
  if (value >= 311 && value <= 314) return 67;
  if (value >= 317 && value <= 338) return 73;
  if (value >= 350 && value <= 359) return 61;
  if (value >= 362 && value <= 377) return 66;
  if (value >= 386 && value <= 395) return 95;
  return null;
}

function computeFeelsLike(temperature, windKmh, humidity) {
  if (temperature === null) return null;
  if (temperature <= 10.0 && windKmh !== null && windKmh > 4.8) {
    const v = windKmh ** 0.16;
    const chill = 13.12 + 0.6215 * temperature - 11.37 * v + 0.3965 * temperature * v;
    return round(chill, 1);
  }
  if (temperature >= 27.0 && humidity !== null) {
    const tF = temperature * 9.0 / 5.0 + 32.0;
    const r = humidity;
    const hi =
      -42.379 +
      2.04901523 * tF +
      10.14333127 * r -
      0.22475541 * tF * r -
      6.83783e-3 * tF * tF -
      5.481717e-2 * r * r +
      1.22874e-3 * tF * tF * r +
      8.5282e-4 * tF * r * r -
      1.99e-6 * tF * tF * r * r;
    return round((hi - 32.0) * 5.0 / 9.0, 1);
  }
  return round(temperature, 1);
}

function arrayValue(array, index) {
  return Array.isArray(array) && index < array.length ? array[index] : null;
}

export async function fetchOpenMeteo(lat, lon, tzName) {
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    hourly: [
      'temperature_2m',
      'apparent_temperature',
      'precipitation_probability',
      'weather_code',
      'relative_humidity_2m',
      'wind_speed_10m',
    ].join(','),
    daily: [
      'temperature_2m_max',
      'temperature_2m_min',
      'precipitation_probability_max',
      'weather_code',
    ].join(','),
    current: [
      'temperature_2m',
      'apparent_temperature',
      'precipitation_probability',
      'weather_code',
      'relative_humidity_2m',
      'wind_speed_10m',
    ].join(','),
    past_days: '1',
    forecast_days: '16',
    timezone: tzName || 'auto',
  });
  const data = await fetchJson(`${OPEN_METEO_URL}?${params.toString()}`);
  const hourlyOut = {};
  const hourly = data.hourly || {};
  const times = hourly.time || [];
  for (let i = 0; i < times.length; i += 1) {
    const key = `${String(times[i]).slice(0, 13)}:00`;
    hourlyOut[key] = {
      temperature: num(arrayValue(hourly.temperature_2m, i)),
      feels_like: num(arrayValue(hourly.apparent_temperature, i)),
      precip_prob: num(arrayValue(hourly.precipitation_probability, i)),
      weather_code: num(arrayValue(hourly.weather_code, i)),
      humidity: num(arrayValue(hourly.relative_humidity_2m, i)),
      wind_speed: num(arrayValue(hourly.wind_speed_10m, i)),
    };
  }

  const current = data.current || {};
  const currentOut = Object.keys(current).length
    ? {
        temperature: num(current.temperature_2m),
        feels_like: num(current.apparent_temperature),
        precip_prob: num(current.precipitation_probability),
        weather_code: num(current.weather_code),
        humidity: num(current.relative_humidity_2m),
        wind_speed: num(current.wind_speed_10m),
      }
    : null;

  const dailyOut = {};
  const daily = data.daily || {};
  const dates = daily.time || [];
  for (let i = 0; i < dates.length; i += 1) {
    dailyOut[dates[i]] = {
      temp_max: num(arrayValue(daily.temperature_2m_max, i)),
      temp_min: num(arrayValue(daily.temperature_2m_min, i)),
      precip_prob: num(arrayValue(daily.precipitation_probability_max, i)),
      weather_code: num(arrayValue(daily.weather_code, i)),
    };
  }

  return {
    source: 'open_meteo',
    timezone: data.timezone || null,
    hourly: hourlyOut,
    daily: dailyOut,
    current: currentOut,
  };
}

export async function fetchMetno(lat, lon, tzName, env = {}) {
  const tz = resolveTimezone(tzName);
  const params = new URLSearchParams({
    lat: Number(lat).toFixed(4),
    lon: Number(lon).toFixed(4),
  });
  const headers = {
    'User-Agent': env.METNO_USER_AGENT || USER_AGENT,
    Accept: 'application/json',
  };
  const data = await fetchJson(`${METNO_URL}?${params.toString()}`, { headers });
  const series = ((data.properties || {}).timeseries) || [];
  const hourlyOut = {};

  for (const item of series) {
    const rawTime = item && item.time;
    if (!rawTime) continue;
    const dt = new Date(rawTime);
    if (Number.isNaN(dt.getTime())) continue;
    const key = hourKeyInTz(dt, tz);
    const payload = item.data || {};
    const instant = ((payload.instant || {}).details) || {};
    const temperature = num(instant.air_temperature);
    const windMs = num(instant.wind_speed);
    const windKmh = windMs === null ? null : round(windMs * 3.6, 1);
    const humidity = num(instant.relative_humidity);

    const next1 = payload.next_1_hours || {};
    const next6 = payload.next_6_hours || {};
    const next12 = payload.next_12_hours || {};
    const detailBlock = Object.keys(next1).length ? next1 : (Object.keys(next6).length ? next6 : next12);
    const symbol = ((detailBlock.summary || {}).symbol_code) || null;
    const amount = num((next1.details || {}).precipitation_amount);

    const code = codeFromMetnoSymbol(symbol);
    const feels = computeFeelsLike(temperature, windKmh, humidity);
    const precipProb = precipProbFromMetno(symbol, amount);

    hourlyOut[key] = {
      temperature,
      feels_like: feels,
      precip_prob: precipProb,
      weather_code: code,
      humidity,
      wind_speed: windKmh,
    };
  }

  const dailyOut = {};
  const grouped = {};
  for (const key of Object.keys(hourlyOut).sort()) {
    const day = key.slice(0, 10);
    (grouped[day] = grouped[day] || []).push(hourlyOut[key]);
  }
  for (const day of Object.keys(grouped)) {
    const entries = grouped[day];
    const temps = entries.map((entry) => entry.temperature).filter((value) => value !== null);
    if (!temps.length) continue;
    const precipValues = entries
      .map((entry) => entry.precip_prob)
      .filter((value) => value !== null);
    dailyOut[day] = {
      temp_max: Math.max(...temps),
      temp_min: Math.min(...temps),
      precip_prob: precipValues.length ? Math.max(...precipValues) : null,
      weather_code: modeInt(entries.map((entry) => entry.weather_code)),
    };
  }

  return {
    source: 'metno',
    timezone: tz,
    hourly: hourlyOut,
    daily: dailyOut,
    current: null,
  };
}

export async function fetchWttr(lat, lon, tzName) {
  const tz = resolveTimezone(tzName);
  const url = `https://wttr.in/${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}?format=j1`;
  const data = await fetchJson(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
  const points = [];
  for (const day of data.weather || []) {
    const dayStr = day.date;
    if (!dayStr) continue;
    for (const hour of day.hourly || []) {
      const hh = Math.trunc((parseInt(hour.time, 10) || 0) / 100);
      const year = Number(dayStr.slice(0, 4));
      const month = Number(dayStr.slice(5, 7));
      const dateNum = Number(dayStr.slice(8, 10));
      if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(dateNum)) continue;
      const dtMs = Date.UTC(year, month - 1, dateNum, hh, 0, 0);
      const chanceRain = num(hour.chanceofrain) ?? 0;
      const chanceSnow = num(hour.chanceofsnow) ?? 0;
      const chanceThunder = num(hour.chanceofthunder) ?? 0;
      points.push({
        dtMs,
        temperature: num(hour.tempC),
        feels_like: num(hour.FeelsLikeC),
        precip_prob: Math.min(100, Math.max(chanceRain, chanceSnow, chanceThunder)),
        weather_code: codeFromWwo(parseInt(hour.weatherCode, 10) || 0),
      });
    }
  }
  points.sort((a, b) => a.dtMs - b.dtMs);
  const hourlyOut = {};

  if (points.length === 1) {
    const p = points[0];
    hourlyOut[hourKeyFromUtcMs(p.dtMs)] = {
      temperature: p.temperature,
      feels_like: p.feels_like,
      precip_prob: p.precip_prob,
      weather_code: p.weather_code,
      humidity: null,
      wind_speed: null,
    };
  } else if (points.length > 1) {
    const byTime = new Map();
    for (const p of points) byTime.set(p.dtMs, p);
    let cur = points[0].dtMs;
    const last = points[points.length - 1].dtMs;
    let idx = 0;
    const lerp = (a, b, ratio) => {
      if (a === null) return b;
      if (b === null) return a;
      return round(a + (b - a) * ratio, 1);
    };
    while (cur <= last) {
      while (idx < points.length - 2 && points[idx + 1].dtMs <= cur) idx += 1;
      const p1 = points[idx];
      const p2 = points[Math.min(idx + 1, points.length - 1)];
      let interp;
      if (cur <= p1.dtMs || p1.dtMs === p2.dtMs) {
        interp = {
          temperature: p1.temperature,
          feels_like: p1.feels_like,
          precip_prob: p1.precip_prob,
          weather_code: p1.weather_code,
        };
      } else if (cur >= p2.dtMs) {
        interp = {
          temperature: p2.temperature,
          feels_like: p2.feels_like,
          precip_prob: p2.precip_prob,
          weather_code: p2.weather_code,
        };
      } else {
        const ratio = (cur - p1.dtMs) / (p2.dtMs - p1.dtMs);
        interp = {
          temperature: lerp(p1.temperature, p2.temperature, ratio),
          feels_like: lerp(p1.feels_like, p2.feels_like, ratio),
          precip_prob: lerp(p1.precip_prob, p2.precip_prob, ratio),
          weather_code: Math.abs(cur - p1.dtMs) <= Math.abs(p2.dtMs - cur)
            ? p1.weather_code
            : p2.weather_code,
        };
      }
      hourlyOut[hourKeyFromUtcMs(cur)] = {
        ...interp,
        humidity: null,
        wind_speed: null,
      };
      cur += 3600000;
    }
    for (const p of points) {
      const key = hourKeyFromUtcMs(p.dtMs);
      if (!Object.prototype.hasOwnProperty.call(hourlyOut, key)) {
        hourlyOut[key] = {
          temperature: p.temperature,
          feels_like: p.feels_like,
          precip_prob: p.precip_prob,
          weather_code: p.weather_code,
          humidity: null,
          wind_speed: null,
        };
      }
    }
  }

  const dailyOut = {};
  for (const day of data.weather || []) {
    const dayStr = day.date;
    if (!dayStr) continue;
    const codes = [];
    const precipValues = [];
    for (const hour of day.hourly || []) {
      const code = codeFromWwo(parseInt(hour.weatherCode, 10) || 0);
      codes.push(code);
      for (const field of ['chanceofrain', 'chanceofsnow', 'chanceofthunder']) {
        const value = num(hour[field]);
        if (value !== null) precipValues.push(value);
      }
    }
    dailyOut[dayStr] = {
      temp_max: num(day.maxtempC),
      temp_min: num(day.mintempC),
      precip_prob: precipValues.length ? Math.min(100, Math.max(...precipValues)) : null,
      weather_code: modeInt(codes),
    };
  }

  return {
    source: 'wttr',
    timezone: tz,
    hourly: hourlyOut,
    daily: dailyOut,
    current: null,
  };
}

function conditionFamily(code) {
  if (code === null || code === undefined) return 'unknown';
  const value = Math.trunc(code);
  if (value === 95 || value === 96 || value === 99) return 'storm';
  if ([71, 73, 75, 77, 85, 86].includes(value)) return 'snow';
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(value)) return 'rain';
  if ([0, 1, 2, 3, 45, 48].includes(value)) return 'dry';
  return 'other';
}

function meanAbsDeviation(values) {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + Math.abs(value - mean), 0) / values.length;
}

export function computeReliability(rows) {
  const count = rows.length;
  if (count <= 1) return 50;
  const base = count === 2 ? 75 : 95;

  const tempValues = [];
  for (const row of rows) {
    const temps = [row.temp_max, row.temp_min].filter((value) => value !== null && value !== undefined);
    if (temps.length) tempValues.push(temps.reduce((sum, value) => sum + value, 0) / temps.length);
  }
  const tempDev = meanAbsDeviation(tempValues);
  const tempScore = tempDev === null ? 1 : Math.max(0, Math.min(1, 1 - tempDev / 5));

  const codes = rows
    .filter((row) => row.weather_code !== null && row.weather_code !== undefined)
    .map((row) => conditionFamily(row.weather_code));
  let conditionScore = 1;
  if (codes.length >= 2) {
    const counts = new Map();
    let maxCount = 0;
    for (const code of codes) {
      const c = (counts.get(code) || 0) + 1;
      counts.set(code, c);
      if (c > maxCount) maxCount = c;
    }
    conditionScore = maxCount / codes.length;
  }

  const precipValues = rows
    .map((row) => row.precip_prob)
    .filter((value) => value !== null && value !== undefined);
  const precipDev = meanAbsDeviation(precipValues);
  const precipScore = precipDev === null ? 1 : Math.max(0, Math.min(1, 1 - precipDev / 60));

  const agreement = 0.5 * tempScore + 0.3 * conditionScore + 0.2 * precipScore;
  return Math.max(0, Math.min(100, Math.round(base * agreement)));
}

function reliabilityLabel(score) {
  if (score >= 80) return 'Alta';
  if (score >= 60) return 'Media';
  return 'Bassa';
}

export function aggregateHourly(providers, tz, hours = 121, now = new Date()) {
  const out = [];
  for (const key of localHourKeys(tz, hours, now)) {
    const entries = [];
    for (const provider of providers) {
      if (provider.hourly && Object.prototype.hasOwnProperty.call(provider.hourly, key)) {
        entries.push([provider.source, provider.hourly[key]]);
      }
    }
    if (!entries.length) continue;
    const temperature = avg(entries.map(([, row]) => row.temperature));
    if (temperature === null) continue;
    const feels = avg(entries.map(([, row]) => row.feels_like));
    let precip = avg(entries.map(([, row]) => row.precip_prob));
    if (precip !== null) precip = Math.max(0, Math.min(100, round(precip, 1)));
    const humidity = avg(entries.map(([, row]) => row.humidity));
    const wind = avg(entries.map(([, row]) => row.wind_speed));
    const code = modeInt(entries.map(([, row]) => row.weather_code));
    out.push({
      time: key,
      temperature,
      feels_like: feels,
      precip_prob: precip,
      weather_code: code,
      condition: conditionForCode(code),
      humidity,
      wind_speed: wind,
      source_count: entries.length,
      sources: entries.map(([source]) => source),
    });
  }
  return out;
}

export function aggregateDaily(providers, tz, limitDays = 15, now = new Date()) {
  const todayStr = dateStringInTz(now, tz);
  const dates = new Set();
  for (const provider of providers) {
    for (const day of Object.keys(provider.daily || {})) {
      if (day >= todayStr) dates.add(day);
    }
  }
  const out = [];
  for (const day of [...dates].sort().slice(0, limitDays)) {
    const entries = [];
    for (const provider of providers) {
      if (provider.daily && Object.prototype.hasOwnProperty.call(provider.daily, day)) {
        entries.push([provider.source, provider.daily[day]]);
      }
    }
    if (!entries.length) continue;
    const rows = entries.map(([, row]) => row);
    const code = modeInt(rows.map((row) => row.weather_code));
    let precipProb = null;
    if (rows.some((row) => row.precip_prob !== null && row.precip_prob !== undefined)) {
      const raw = avg(rows.map((row) => row.precip_prob));
      precipProb = Math.max(0, Math.min(100, round(raw ?? 0, 1)));
    }
    const reliability = computeReliability(rows);
    out.push({
      date: day,
      temp_max: avg(rows.map((row) => row.temp_max)),
      temp_min: avg(rows.map((row) => row.temp_min)),
      precip_prob: precipProb,
      weather_code: code,
      condition: conditionForCode(code),
      source_count: rows.length,
      sources: entries.map(([source]) => source),
      reliability,
      reliability_label: reliabilityLabel(reliability),
    });
  }
  return out;
}

export function buildWeatherResult(providers, options = {}) {
  const {
    lat,
    lon,
    tzLabel = DEFAULT_TZ,
    name = null,
    now = new Date(),
    sources = DEFAULT_SOURCES,
    errors = {},
  } = options;
  const hourly = aggregateHourly(providers, tzLabel, 121, now);
  if (!hourly.length) {
    throw new Error('Dati orari non disponibili per questa località.');
  }
  const daily = aggregateDaily(providers, tzLabel, 15, now);
  const enabled = SOURCE_KEYS.filter((key) => sources[key]);
  return {
    location: {
      name: name || 'Posizione selezionata',
      lat,
      lon,
      timezone: tzLabel,
    },
    generated_at: formatIsoWithOffset(now, tzLabel),
    sources: {
      enabled,
      active: providers.map((provider) => provider.source),
      errors,
    },
    current: hourly[0],
    hourly,
    daily,
  };
}

export async function fetchAllProviders(lat, lon, tzLabel, sources, env = {}) {
  const errors = {};
  const jobs = [];
  for (const key of SOURCE_KEYS) {
    if (!sources[key]) continue;
    if (key === 'open_meteo') jobs.push(['open_meteo', fetchOpenMeteo(lat, lon, tzLabel, env)]);
    else if (key === 'metno') jobs.push(['metno', fetchMetno(lat, lon, tzLabel, env)]);
    else if (key === 'wttr') jobs.push(['wttr', fetchWttr(lat, lon, tzLabel, env)]);
  }
  const results = await Promise.allSettled(jobs.map(([, job]) => job));
  const providers = [];
  for (let i = 0; i < jobs.length; i += 1) {
    const key = jobs[i][0];
    const result = results[i];
    if (result.status === 'rejected') {
      errors[key] = (result.reason && result.reason.message) || String(result.reason || 'errore');
      continue;
    }
    if (!result.value || !Object.keys(result.value.hourly || {}).length) {
      errors[key] = 'Nessun dato orario ricevuto';
      continue;
    }
    providers.push(result.value);
  }
  return { providers, errors };
}

async function fetchSources(env) {
  const sources = { ...DEFAULT_SOURCES };
  try {
    const base = String(env.BACKEND_ORIGIN || DEFAULT_BACKEND).replace(/\/+$/, '');
    const response = await fetchWithTimeout(
      `${base}/meteo/api/settings`,
      { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } },
      4000
    );
    if (!response.ok) return sources;
    const data = await response.json();
    const stored = data && data.sources;
    if (stored && typeof stored === 'object') {
      for (const key of SOURCE_KEYS) {
        if (Object.prototype.hasOwnProperty.call(stored, key)) sources[key] = !!stored[key];
      }
    }
  } catch {
    return sources;
  }
  return sources;
}

function cacheTtl(env) {
  const parsed = Number(env.WEATHER_CACHE_TTL);
  if (!Number.isFinite(parsed)) return DEFAULT_CACHE_TTL;
  return Math.max(30, Math.trunc(parsed));
}

function cacheRequest(cacheUrl) {
  return new Request(cacheUrl, { method: 'GET' });
}

async function readCache(cacheUrl) {
  const mem = memoryCache.get(cacheUrl);
  if (mem && Date.now() < mem.expires) return mem.data;
  if (typeof caches !== 'undefined' && caches && caches.default) {
    try {
      const cached = await caches.default.match(cacheRequest(cacheUrl));
      if (cached) {
        const data = await cached.json();
        const expires = Date.parse(cached.headers.get('Expires') || '') || Date.now() + 60000;
        memoryCache.set(cacheUrl, { data, expires });
        return data;
      }
    } catch {
      return null;
    }
  }
  return null;
}

async function writeCache(cacheUrl, data, ttl) {
  memoryCache.set(cacheUrl, { data, expires: Date.now() + ttl * 1000 });
  if (typeof caches !== 'undefined' && caches && caches.default) {
    try {
      const response = new Response(JSON.stringify(data), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `max-age=${ttl}`,
          Expires: new Date(Date.now() + ttl * 1000).toUTCString(),
        },
      });
      await caches.default.put(cacheRequest(cacheUrl), response);
    } catch {
      /* cache edge non disponibile */
    }
  }
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function handleWeatherRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const latRaw = url.searchParams.get('lat');
  const lonRaw = url.searchParams.get('lon');
  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  if (latRaw === null || lonRaw === null || latRaw === '' || lonRaw === ''
      || !Number.isFinite(lat) || !Number.isFinite(lon)
      || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return jsonResponse({ detail: 'Parametri coordinate non validi' }, 400);
  }

  const tzLabel = resolveTimezone(url.searchParams.get('tz'));
  const name = url.searchParams.get('name');
  const refreshParam = (url.searchParams.get('refresh') || '').toLowerCase();
  const refresh = refreshParam === 'true' || refreshParam === '1';
  const sources = await fetchSources(env);
  if (!SOURCE_KEYS.some((key) => sources[key])) {
    return jsonResponse(
      { detail: 'Nessuna fonte meteo attiva: abilita almeno una fonte nelle impostazioni.' },
      400
    );
  }

  const cacheParams = new URLSearchParams({
    lat: lat.toFixed(4),
    lon: lon.toFixed(4),
    tz: tzLabel,
    name: name || '',
    sources: SOURCE_KEYS.map((key) => `${key}=${sources[key] ? 1 : 0}`).join(','),
  });
  const cacheUrl = `${new URL('/__weather_cache', url.origin).toString()}?${cacheParams.toString()}`;
  if (!refresh) {
    const cached = await readCache(cacheUrl);
    if (cached) return jsonResponse(cached);
  }

  const { providers, errors } = await fetchAllProviders(lat, lon, tzLabel, sources, env);
  if (!providers.length) {
    const detail = Object.entries(errors)
      .map(([key, message]) => `${key}: ${message}`)
      .join('; ');
    return jsonResponse(
      {
        detail: 'Nessuna fonte meteo ha risposto correttamente'
          + (detail ? ` (${detail})` : '.'),
      },
      503
    );
  }

  let result;
  try {
    result = buildWeatherResult(providers, {
      lat,
      lon,
      tzLabel,
      name,
      sources,
      errors,
    });
  } catch (err) {
    return jsonResponse(
      { detail: (err && err.message) || 'Dati meteo non disponibili.' },
      503
    );
  }

  await writeCache(cacheUrl, result, cacheTtl(env));
  return jsonResponse(result);
}
