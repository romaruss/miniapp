(function (global) {
  'use strict';

  const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';
  const DEFAULT_COMMENT = "Giornata simile alla precedente: nessuna sorpresa in vista! 😊";

  const RAIN_CODES = new Set([51, 53, 55, 61, 63, 65, 80, 81, 82]);
  const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
  const FREEZING_CODES = new Set([56, 57, 66, 67]);
  const STORM_CODES = new Set([95, 96, 99]);
  const DRY_CODES = new Set([0, 1, 2, 3, 45, 48]);
  const WET_CODES = new Set([...RAIN_CODES, ...SNOW_CODES, ...FREEZING_CODES, ...STORM_CODES]);

  function num(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function valueAt(array, index) {
    if (!Array.isArray(array) || index >= array.length) return null;
    return num(array[index]);
  }

  function normCode(value) {
    const n = num(value);
    return n === null ? null : Math.round(n);
  }

  function parseOpenMeteoDaily(data) {
    const days = {};
    const daily = data && data.daily;
    if (!daily || !Array.isArray(daily.time)) return days;
    for (let i = 0; i < daily.time.length; i++) {
      const date = daily.time[i];
      if (!date) continue;
      days[date] = {
        date,
        tmax: valueAt(daily.temperature_2m_max, i),
        tmin: valueAt(daily.temperature_2m_min, i),
        precipSum: valueAt(daily.precipitation_sum, i),
        precipProb: valueAt(daily.precipitation_probability_max, i),
        code: valueAt(daily.weather_code, i),
        windMax: valueAt(daily.wind_speed_10m_max, i),
        windGust: valueAt(daily.wind_gusts_10m_max, i),
      };
    }
    return days;
  }

  function zonedNow(now, tz) {
    const date = now instanceof Date ? now : new Date();
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz || 'Europe/Rome',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(date);
      const map = {};
      for (const part of parts) {
        if (part.type !== 'literal') map[part.type] = part.value;
      }
      const hour = parseInt(map.hour, 10);
      return {
        today: `${map.year}-${map.month}-${map.day}`,
        hour: Number.isFinite(hour) ? hour : date.getHours(),
      };
    } catch (err) {
      const mm = String(date.getMonth() + 1).padStart(2, '0');
      const dd = String(date.getDate()).padStart(2, '0');
      return {
        today: `${date.getFullYear()}-${mm}-${dd}`,
        hour: date.getHours(),
      };
    }
  }

  function shiftDate(dateStr, delta) {
    const parts = String(dateStr).split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return '';
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + delta));
    return dt.toISOString().slice(0, 10);
  }

  function isSnowy(day) {
    const code = normCode(day.code);
    const prob = day.precipProb;
    const sum = day.precipSum;
    const wetEnough = (prob !== null && prob >= 25) || (sum !== null && sum >= 0.3);
    if (SNOW_CODES.has(code) && wetEnough) return true;
    return !DRY_CODES.has(code)
      && prob !== null && prob >= 50
      && day.tmax !== null && day.tmax <= 2;
  }

  function isFreezing(day) {
    const code = normCode(day.code);
    if (!FREEZING_CODES.has(code)) return false;
    return (day.precipProb !== null && day.precipProb >= 25)
      || (day.precipSum !== null && day.precipSum >= 0.3);
  }

  function isStorm(day) {
    return STORM_CODES.has(normCode(day.code));
  }

  function isWet(day) {
    const prob = day.precipProb;
    const sum = day.precipSum;
    if ((prob !== null && prob >= 40) || (sum !== null && sum >= 1.0)) return true;
    const code = normCode(day.code);
    if (!WET_CODES.has(code)) return false;
    return (prob !== null && prob >= 25) || (sum !== null && sum >= 0.4);
  }

  function heavyPrecip(day) {
    return (day.precipProb !== null && day.precipProb >= 65)
      || (day.precipSum !== null && day.precipSum >= 5);
  }

  function avgTemp(day) {
    if (day.tmax !== null && day.tmin !== null) return (day.tmax + day.tmin) / 2;
    return day.tmax !== null ? day.tmax : day.tmin;
  }

  function tempPart(target, ref, refLabel, suppressFrost) {
    if (target.tmax !== null && target.tmax >= 32) {
      return "possibile ondata di calore, prepara l'acqua";
    }
    const newFrost = !suppressFrost && target.tmin !== null && target.tmin <= 0
      && (ref.tmin === null || ref.tmin > 0 || target.tmin <= -2);
    if (newFrost) return 'rischio gelo, copriti bene';

    const ta = avgTemp(target);
    const ra = avgTemp(ref);
    if (ta === null || ra === null) return '';
    const delta = ta - ra;
    if (Math.abs(delta) < 3) return '';
    const diff = Math.round(Math.abs(delta));
    return delta > 0
      ? `qualche grado in più rispetto a ${refLabel} (+${diff}°)`
      : `qualche grado in meno rispetto a ${refLabel} (-${diff}°)`;
  }

  function precipPart(target, ref, refLabel) {
    const tSnow = isSnowy(target);
    const rSnow = isSnowy(ref);
    if (tSnow && !rSnow) return 'possibile neve, tira fuori il cappotto';

    const tFreezing = isFreezing(target);
    const rFreezing = isFreezing(ref);
    if (tFreezing && !rFreezing) return 'possibile pioggia gelata, occhio al ghiaccio';

    const tStorm = isStorm(target);
    const rStorm = isStorm(ref);
    if (tStorm && !rStorm) return "possibile temporale, meglio l'ombrello";

    const tWet = isWet(target);
    const rWet = isWet(ref);
    if (tWet && !rWet) {
      return heavyPrecip(target)
        ? 'pioggia probabile, ombrello in borsa'
        : 'possibile pioggia, meglio un ombrello';
    }
    if (tWet && rWet) {
      if (!tSnow && !tFreezing && target.precipSum !== null && ref.precipSum !== null
          && target.precipSum >= 2 && target.precipSum >= ref.precipSum * 1.5 + 1) {
        return `più piovoso di ${refLabel}, qualche goccia in più`;
      }
      return '';
    }
    if (!tWet && rWet) return 'giornata più asciutta, goditela';
    return '';
  }

  function windPart(target, ref) {
    const tWind = target.windMax;
    const tGust = target.windGust;
    const rWind = ref.windMax;
    const rGust = ref.windGust;
    const notableTarget = (tWind !== null && tWind >= 30) || (tGust !== null && tGust >= 50);
    if (!notableTarget) return '';
    const notableRef = (rWind !== null && rWind >= 30) || (rGust !== null && rGust >= 50);
    const stronger = !notableRef
      || ((tWind !== null && rWind !== null && tWind - rWind >= 10)
        || (tGust !== null && rGust !== null && tGust - rGust >= 15));
    if (!stronger) return '';
    if (tGust !== null && tGust >= 70) return 'raffiche molto forti, meglio stare al riparo';
    if (tGust !== null && tGust >= 50) return 'raffiche forti, tieni fermo il cappello';
    return 'vento forte, tieni fermo il cappello';
  }

  function emojiFor(text) {
    if (/neve/.test(text)) return '❄️';
    if (/gelata/.test(text)) return '🧊';
    if (/temporal/.test(text)) return '⛈️';
    if (/pioggia|piovoso|goccia/.test(text)) return '☔';
    if (/calore/.test(text)) return '☀️';
    if (/gelo/.test(text)) return '🧣';
    if (/raffiche|vento/.test(text)) return '💨';
    if (/asciutta/.test(text)) return '🌤️';
    if (/in più/.test(text)) return '😎';
    if (/in meno/.test(text)) return '🧥';
    return '😊';
  }

  function buildCommentFromDays(days, meta) {
    if (!days || !meta || !meta.today) return '';
    const morning = Number(meta.hour) < 12;
    const targetDate = morning ? meta.today : shiftDate(meta.today, 1);
    const refDate = morning ? shiftDate(meta.today, -1) : meta.today;
    const target = days[targetDate];
    const ref = days[refDate];
    if (!target || !ref) return '';

    const refLabel = morning ? 'ieri' : 'oggi';
    const parts = [];
    const pPart = precipPart(target, ref, refLabel);
    const suppressFrost = /^possibile (?:neve|pioggia gelata)/.test(pPart);
    const tPart = tempPart(target, ref, refLabel, suppressFrost);
    if (tPart) parts.push(tPart);
    if (pPart) parts.push(pPart);
    const wPart = windPart(target, ref);
    if (wPart) parts.push(wPart);

    if (!parts.length) return DEFAULT_COMMENT;

    let joined;
    if (parts.length === 1) joined = parts[0];
    else if (parts.length === 2) joined = `${parts[0]} e ${parts[1]}`;
    else joined = `${parts[0]}, ${parts[1]} e ${parts.slice(2).join(', ')}`;
    return `${morning ? 'Oggi' : 'Domani'} in programma: ${joined}. ${emojiFor(joined)}`;
  }

  async function fetchOutlook(loc, now) {
    if (!loc) return '';
    const lat = Number(loc.lat);
    const lon = Number(loc.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '';
    const tz = loc.timezone || 'Europe/Rome';
    const params = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      timezone: tz,
      past_days: '2',
      forecast_days: '2',
      daily: [
        'temperature_2m_max',
        'temperature_2m_min',
        'precipitation_sum',
        'precipitation_probability_max',
        'weather_code',
        'wind_speed_10m_max',
        'wind_gusts_10m_max',
      ].join(','),
    });
    const response = await fetch(`${OPEN_METEO_URL}?${params.toString()}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Open-Meteo ${response.status}`);
    const data = await response.json();
    const days = parseOpenMeteoDaily(data);
    return buildCommentFromDays(days, zonedNow(now instanceof Date ? now : new Date(), tz));
  }

  global.MeteoOutlook = {
    DEFAULT_COMMENT,
    fetchOutlook,
    buildCommentFromDays,
    parseOpenMeteoDaily,
    zonedNow,
    shiftDate,
  };
})(typeof window !== 'undefined' ? window : globalThis);
