package org.romaruss.massimeteo;

import android.Manifest;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationManager;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UnsupportedEncodingException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.TextStyle;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

public class MeteoWidgetProvider extends AppWidgetProvider {
    public static final String BASE_URL = "https://miniapp-a1o.pages.dev";
    public static final String PREFS = "massimeteo_widget";
    public static final String PREF_API_KEY = "api_key";
    public static final String PREF_LOC_LAT = "saved_lat";
    public static final String PREF_LOC_LON = "saved_lon";
    public static final String PREF_LOC_NAME = "saved_name";
    public static final String PREF_LOC_TZ = "saved_tz";
    public static final String PREF_SELECTED_TIME = "selected_time";

    public static final String ACTION_REFRESH_ALL = "org.romaruss.massimeteo.action.REFRESH_ALL";
    public static final String ACTION_PREV_HOUR = "org.romaruss.massimeteo.action.PREV_HOUR";
    public static final String ACTION_NEXT_HOUR = "org.romaruss.massimeteo.action.NEXT_HOUR";
    public static final String ACTION_PREV_DAY = "org.romaruss.massimeteo.action.PREV_DAY";
    public static final String ACTION_NEXT_DAY = "org.romaruss.massimeteo.action.NEXT_DAY";

    private static final String CACHE_FILE = "widget_weather_cache.json";
    private static final int PAST_DAYS = 2;
    private static final DateTimeFormatter KEY_FORMAT =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm", Locale.US);
    private static final DateTimeFormatter TIME_FORMAT =
            DateTimeFormatter.ofPattern("HH:mm", Locale.ITALIAN);

    private static final AtomicBoolean REFRESHING = new AtomicBoolean(false);

    private static class Geo {
        double lat;
        double lon;
        String name;
        String tz;
    }

    private static class Hour {
        LocalDateTime time;
        double temp;
        boolean hasPrecip;
        double precip;
        String icon;
        String label;
    }

    private static class Day {
        String date;
        double tmax = Double.NaN;
        double tmin = Double.NaN;
        double precipSum = Double.NaN;
        double precipProb = Double.NaN;
        double code = Double.NaN;
        double windMax = Double.NaN;
        double windGust = Double.NaN;
    }

    private static class WeatherData {
        String generatedAt;
        List<Hour> hours;
        Map<String, Hour> byTime;
        Map<String, Day> byDate;

        static WeatherData parse(String json) throws Exception {
            JSONObject root = new JSONObject(json);
            WeatherData data = new WeatherData();
            data.generatedAt = root.optString("generated_at", null);
            data.hours = new ArrayList<>();
            data.byTime = new TreeMap<>();
            data.byDate = new TreeMap<>();
            JSONArray daily = root.optJSONArray("daily");
            if (daily != null) {
                for (int i = 0; i < daily.length(); i++) {
                    JSONObject o = daily.optJSONObject(i);
                    if (o == null) continue;
                    String date = o.optString("date", "");
                    if (date.length() < 10) continue;
                    Day d = new Day();
                    d.date = date;
                    d.tmax = o.optDouble("tmax", Double.NaN);
                    d.tmin = o.optDouble("tmin", Double.NaN);
                    d.precipSum = o.optDouble("precip_sum", Double.NaN);
                    d.precipProb = o.optDouble("precip_prob", Double.NaN);
                    d.code = o.optDouble("weather_code", Double.NaN);
                    d.windMax = o.optDouble("wind_max", Double.NaN);
                    d.windGust = o.optDouble("gust_max", Double.NaN);
                    data.byDate.put(date, d);
                }
            }
            JSONArray arr = root.optJSONArray("hourly");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    String time = o.optString("time", "");
                    double temp = o.optDouble("temperature", Double.NaN);
                    if (time.length() < 16 || !Double.isFinite(temp)) continue;
                    try {
                        Hour h = new Hour();
                        String key = time.substring(0, 16);
                        h.time = LocalDateTime.parse(key, KEY_FORMAT);
                        h.temp = temp;
                        h.icon = o.optString("icon", "🌡️");
                        h.label = o.optString("label", "");
                        double precip = o.optDouble("precip_prob", Double.NaN);
                        h.hasPrecip = Double.isFinite(precip);
                        h.precip = h.hasPrecip ? precip : 0.0;
                        data.byTime.put(key, h);
                    } catch (Exception ignored) {
                        /* salta righe non valide */
                    }
                }
            }
            data.hours.addAll(data.byTime.values());
            if (data.hours.isEmpty()) throw new IOException("Nessun dato orario");
            return data;
        }

        String defaultKey() {
            if (generatedAt != null && generatedAt.length() >= 13) {
                String key = generatedAt.substring(0, 13) + ":00";
                if (byTime.containsKey(key)) return key;
            }
            String nowKey = LocalDateTime.now()
                    .withMinute(0)
                    .withSecond(0)
                    .withNano(0)
                    .format(KEY_FORMAT);
            if (byTime.containsKey(nowKey)) return nowKey;
            String next = null;
            for (String key : byTime.keySet()) {
                if (key.compareTo(nowKey) >= 0) {
                    next = key;
                    break;
                }
            }
            if (next != null) return next;
            return hours.get(hours.size() - 1).time.format(KEY_FORMAT);
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        Context app = context.getApplicationContext();
        for (int id : appWidgetIds) renderWidget(app, appWidgetManager, id);
        BroadcastReceiver.PendingResult result = goAsync();
        refreshAsync(app, result);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) {
            super.onReceive(context, intent);
            return;
        }
        String action = intent.getAction();
        Context app = context.getApplicationContext();

        if (ACTION_REFRESH_ALL.equals(action)) {
            BroadcastReceiver.PendingResult result = goAsync();
            refreshAsync(app, result);
            return;
        }

        if (ACTION_PREV_HOUR.equals(action)
                || ACTION_NEXT_HOUR.equals(action)
                || ACTION_PREV_DAY.equals(action)
                || ACTION_NEXT_DAY.equals(action)) {
            int id = intent.getIntExtra(
                    AppWidgetManager.EXTRA_APPWIDGET_ID,
                    AppWidgetManager.INVALID_APPWIDGET_ID);
            if (id != AppWidgetManager.INVALID_APPWIDGET_ID) navigate(app, id, action);
            return;
        }

        super.onReceive(context, intent);
    }

    public static void triggerRefreshAll(Context context) {
        ComponentName cn = new ComponentName(context, MeteoWidgetProvider.class);
        int[] ids = AppWidgetManager.getInstance(context).getAppWidgetIds(cn);
        if (ids == null || ids.length == 0) return;
        Intent intent = new Intent(context, MeteoWidgetProvider.class);
        intent.setAction(ACTION_REFRESH_ALL);
        context.sendBroadcast(intent);
    }

    private static void refreshAsync(Context context, BroadcastReceiver.PendingResult result) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(context);
        ComponentName cn = new ComponentName(context, MeteoWidgetProvider.class);
        int[] ids = mgr.getAppWidgetIds(cn);
        if (ids == null || ids.length == 0) {
            if (result != null) result.finish();
            return;
        }
        if (!REFRESHING.compareAndSet(false, true)) {
            if (result != null) result.finish();
            return;
        }
        ExecutorService executor = Executors.newSingleThreadExecutor();
        executor.execute(() -> {
            try {
                String json = fetchWeatherJson(context);
                saveCache(context, json);
                context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                        .edit()
                        .remove(PREF_SELECTED_TIME)
                        .apply();
                renderAll(context);
            } catch (Exception ignored) {
                renderAllWithError(context);
            } finally {
                REFRESHING.set(false);
                executor.shutdown();
                if (result != null) result.finish();
            }
        });
    }

    private static void renderAll(Context context) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(context);
        ComponentName cn = new ComponentName(context, MeteoWidgetProvider.class);
        int[] ids = mgr.getAppWidgetIds(cn);
        if (ids == null) return;
        for (int id : ids) renderWidget(context, mgr, id);
    }

    private static void renderAllWithError(Context context) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(context);
        ComponentName cn = new ComponentName(context, MeteoWidgetProvider.class);
        int[] ids = mgr.getAppWidgetIds(cn);
        if (ids == null) return;
        boolean hasCache = readCache(context) != null;
        for (int id : ids) {
            if (hasCache) {
                renderWidget(context, mgr, id);
            } else {
                renderMessage(
                        context, mgr, id, "MassiMeteo", "Dati non disponibili · apri l'app");
            }
        }
    }

    private static void renderWidget(
            Context context, AppWidgetManager mgr, int widgetId) {
        String cache = readCache(context);
        if (cache == null) {
            renderMessage(context, mgr, widgetId, "MassiMeteo", "Caricamento…");
            return;
        }
        try {
            WeatherData data = WeatherData.parse(cache);
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String selected = prefs.getString(PREF_SELECTED_TIME, null);
            if (selected == null || !data.byTime.containsKey(selected)) {
                selected = data.defaultKey();
            }
            renderData(context, mgr, widgetId, data, selected);
        } catch (Exception e) {
            renderMessage(context, mgr, widgetId, "MassiMeteo", "Tocca per aprire l'app");
        }
    }

    private static void renderData(
            Context context,
            AppWidgetManager mgr,
            int widgetId,
            WeatherData data,
            String selectedKey) {
        Hour hour = data.byTime.get(selectedKey);
        if (hour == null) hour = data.byTime.get(data.defaultKey());
        if (hour == null) {
            renderMessage(context, mgr, widgetId, "MassiMeteo", "Dati non disponibili");
            return;
        }

        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_meteo);
        String dayLabel = dayLabel(hour.time.toLocalDate());
        views.setTextViewText(
                R.id.widget_day,
                dayLabel + " · " + hour.time.format(TIME_FORMAT));

        StringBuilder detail = new StringBuilder();
        detail.append(hour.icon == null || hour.icon.isEmpty() ? "🌡️" : hour.icon)
                .append(' ')
                .append(Math.round(hour.temp))
                .append('°');
        if (hour.label != null && !hour.label.isEmpty()) {
            detail.append(" · ").append(hour.label);
        }
        if (hour.hasPrecip) {
            int pct = (int) Math.round(hour.precip);
            if (pct >= 10) detail.append(' ').append(pct).append('%');
        }
        views.setTextViewText(R.id.widget_detail, detail.toString());

        String comment = commentFor(context, data);
        if (comment == null || comment.isEmpty()) {
            views.setViewVisibility(R.id.widget_comment, View.GONE);
            views.setTextViewText(R.id.widget_comment, "");
        } else {
            views.setViewVisibility(R.id.widget_comment, View.VISIBLE);
            views.setTextViewText(R.id.widget_comment, comment);
        }

        views.setOnClickPendingIntent(R.id.widget_center, openAppIntent(context, widgetId));
        views.setOnClickPendingIntent(
                R.id.widget_day_prev, navIntent(context, widgetId, ACTION_PREV_DAY, 1));
        views.setOnClickPendingIntent(
                R.id.widget_day_next, navIntent(context, widgetId, ACTION_NEXT_DAY, 2));
        views.setOnClickPendingIntent(
                R.id.widget_hour_prev, navIntent(context, widgetId, ACTION_PREV_HOUR, 3));
        views.setOnClickPendingIntent(
                R.id.widget_hour_next, navIntent(context, widgetId, ACTION_NEXT_HOUR, 4));

        mgr.updateAppWidget(widgetId, views);
    }

    private static void renderMessage(
            Context context,
            AppWidgetManager mgr,
            int widgetId,
            String day,
            String detail) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_meteo);
        views.setTextViewText(R.id.widget_day, day);
        views.setTextViewText(R.id.widget_detail, detail);
        views.setViewVisibility(R.id.widget_comment, View.GONE);
        views.setTextViewText(R.id.widget_comment, "");
        views.setOnClickPendingIntent(R.id.widget_center, openAppIntent(context, widgetId));
        views.setOnClickPendingIntent(
                R.id.widget_day_prev, navIntent(context, widgetId, ACTION_PREV_DAY, 1));
        views.setOnClickPendingIntent(
                R.id.widget_day_next, navIntent(context, widgetId, ACTION_NEXT_DAY, 2));
        views.setOnClickPendingIntent(
                R.id.widget_hour_prev, navIntent(context, widgetId, ACTION_PREV_HOUR, 3));
        views.setOnClickPendingIntent(
                R.id.widget_hour_next, navIntent(context, widgetId, ACTION_NEXT_HOUR, 4));
        mgr.updateAppWidget(widgetId, views);
    }

    private static void navigate(Context context, int widgetId, String action) {
        String cache = readCache(context);
        if (cache == null) {
            renderWidget(context, AppWidgetManager.getInstance(context), widgetId);
            return;
        }
        try {
            WeatherData data = WeatherData.parse(cache);
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String selectedKey = prefs.getString(PREF_SELECTED_TIME, null);
            if (selectedKey == null || !data.byTime.containsKey(selectedKey)) {
                selectedKey = data.defaultKey();
            }
            Hour current = data.byTime.get(selectedKey);
            if (current == null) return;

            Hour target = null;
            if (ACTION_PREV_HOUR.equals(action) || ACTION_NEXT_HOUR.equals(action)) {
                int index = data.hours.indexOf(current);
                int next = index + (ACTION_PREV_HOUR.equals(action) ? -1 : 1);
                if (index >= 0 && next >= 0 && next < data.hours.size()) {
                    target = data.hours.get(next);
                }
            } else {
                LocalDate targetDate = current.time.toLocalDate()
                        .plusDays(ACTION_NEXT_DAY.equals(action) ? 1 : -1);
                target = nearestHourForDate(data, targetDate, current.time.getHour());
            }

            if (target == null) target = current;
            String newKey = target.time.format(KEY_FORMAT);
            prefs.edit().putString(PREF_SELECTED_TIME, newKey).apply();
            renderData(
                    context,
                    AppWidgetManager.getInstance(context),
                    widgetId,
                    data,
                    newKey);
        } catch (Exception e) {
            renderWidget(context, AppWidgetManager.getInstance(context), widgetId);
        }
    }

    private static Hour nearestHourForDate(
            WeatherData data, LocalDate targetDate, int preferredHour) {
        Hour best = null;
        int bestDiff = Integer.MAX_VALUE;
        for (Hour hour : data.hours) {
            if (!hour.time.toLocalDate().equals(targetDate)) continue;
            int diff = Math.abs(hour.time.getHour() - preferredHour);
            if (diff < bestDiff) {
                bestDiff = diff;
                best = hour;
            }
        }
        return best;
    }

    private static String dayLabel(LocalDate date) {
        LocalDate today = LocalDate.now();
        if (date.equals(today)) return "Oggi";
        if (date.equals(today.minusDays(1))) return "Ieri";
        if (date.equals(today.plusDays(1))) return "Domani";
        String weekday = date.getDayOfWeek().getDisplayName(TextStyle.SHORT, Locale.ITALIAN);
        if (!weekday.isEmpty()) {
            weekday = Character.toUpperCase(weekday.charAt(0)) + weekday.substring(1);
        }
        return weekday + " " + date.getDayOfMonth();
    }

    private static PendingIntent navIntent(
            Context context, int widgetId, String action, int offset) {
        Intent intent = new Intent(context, MeteoWidgetProvider.class);
        intent.setAction(action);
        intent.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
        intent.setData(Uri.parse("massimeteo://widget/" + widgetId + "/" + action));
        return PendingIntent.getBroadcast(
                context,
                widgetId * 10 + offset,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent openAppIntent(Context context, int widgetId) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(
                context,
                widgetId * 10,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static boolean hasLocationPermission(Context context) {
        return context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private static Geo resolveGeo(Context context) throws Exception {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String defaultTz = TimeZone.getDefault().getID();

        Geo deviceGeo = geoFromDeviceLocation(context, prefs, defaultTz);
        if (deviceGeo != null) return deviceGeo;

        Geo backendGeo = geoFromBackendLocate(context, prefs, defaultTz);
        if (backendGeo != null) return backendGeo;

        Geo ipGeo = geoFromIpWhois(prefs, defaultTz);
        if (ipGeo != null) return ipGeo;

        Geo saved = geoFromSavedPrefs(prefs, defaultTz);
        if (saved != null) return saved;

        throw new IOException("Posizione non disponibile");
    }

    private static Geo geoFromDeviceLocation(
            Context context, SharedPreferences prefs, String defaultTz) {
        if (!hasLocationPermission(context)) return null;
        try {
            LocationManager manager =
                    (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
            if (manager == null) return null;
            Location best = null;
            for (String provider : manager.getProviders(true)) {
                Location candidate;
                try {
                    candidate = manager.getLastKnownLocation(provider);
                } catch (SecurityException | IllegalArgumentException e) {
                    continue;
                }
                if (candidate != null
                        && (best == null || candidate.getTime() > best.getTime())) {
                    best = candidate;
                }
            }
            long age = best == null
                    ? Long.MAX_VALUE
                    : System.currentTimeMillis() - best.getTime();
            if (best != null && age < 24L * 60 * 60 * 1000) {
                Geo geo = new Geo();
                geo.lat = best.getLatitude();
                geo.lon = best.getLongitude();
                geo.name = "La mia posizione";
                geo.tz = prefs.getString(PREF_LOC_TZ, defaultTz);
                return geo;
            }
        } catch (Exception ignored) {
            /* permesso negato o provider non disponibile */
        }
        return null;
    }

    private static Geo geoFromBackendLocate(
            Context context, SharedPreferences prefs, String defaultTz) {
        try {
            String body = httpGet(context, BASE_URL + "/meteo/api/locate", 5000);
            JSONObject json = new JSONObject(body);
            double lat = json.optDouble("lat", Double.NaN);
            double lon = json.optDouble("lon", Double.NaN);
            if (!Double.isFinite(lat) || !Double.isFinite(lon)) return null;
            Geo geo = new Geo();
            geo.lat = lat;
            geo.lon = lon;
            geo.name = json.optString("name", "Posizione approssimativa");
            geo.tz = json.optString("timezone", defaultTz);
            return geo;
        } catch (Exception ignored) {
            return null;
        }
    }

    private static Geo geoFromIpWhois(SharedPreferences prefs, String defaultTz) {
        try {
            String body = httpGetRaw("https://ipwho.is/", 5000, null);
            JSONObject json = new JSONObject(body);
            if (!json.optBoolean("success", true)) return null;
            double lat = json.optDouble("latitude", Double.NaN);
            double lon = json.optDouble("longitude", Double.NaN);
            if (!Double.isFinite(lat) || !Double.isFinite(lon)) return null;
            Geo geo = new Geo();
            geo.lat = lat;
            geo.lon = lon;
            String name = json.optString("city", "");
            if (name.isEmpty()) name = json.optString("region", "");
            if (name.isEmpty()) name = "Posizione approssimativa";
            geo.name = name;
            JSONObject tz = json.optJSONObject("timezone");
            String tzId = tz != null ? tz.optString("id", defaultTz) : defaultTz;
            geo.tz = tzId == null || tzId.isEmpty() ? defaultTz : tzId;
            return geo;
        } catch (Exception ignored) {
            return null;
        }
    }

    private static Geo geoFromSavedPrefs(SharedPreferences prefs, String defaultTz) {
        try {
            String latRaw = prefs.getString(PREF_LOC_LAT, null);
            String lonRaw = prefs.getString(PREF_LOC_LON, null);
            if (latRaw == null || lonRaw == null) return null;
            double lat = Double.parseDouble(latRaw);
            double lon = Double.parseDouble(lonRaw);
            if (!Double.isFinite(lat) || !Double.isFinite(lon)) return null;
            Geo geo = new Geo();
            geo.lat = lat;
            geo.lon = lon;
            geo.name = prefs.getString(PREF_LOC_NAME, "Posizione salvata");
            geo.tz = prefs.getString(PREF_LOC_TZ, defaultTz);
            return geo;
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String fetchWeatherJson(Context context) throws Exception {
        Geo geo = resolveGeo(context);
        String tz = geo.tz == null || geo.tz.isEmpty()
                ? TimeZone.getDefault().getID()
                : geo.tz;
        String name = geo.name == null ? "" : geo.name;

        String backendUrl = BASE_URL + "/meteo/api/weather"
                + "?lat=" + enc(String.valueOf(geo.lat))
                + "&lon=" + enc(String.valueOf(geo.lon))
                + "&tz=" + enc(tz)
                + "&name=" + enc(name);

        String openUrl = "https://api.open-meteo.com/v1/forecast"
                + "?latitude=" + enc(String.valueOf(geo.lat))
                + "&longitude=" + enc(String.valueOf(geo.lon))
                + "&hourly=temperature_2m,weather_code,precipitation_probability"
                + "&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,"
                + "precipitation_probability_max,weather_code,wind_speed_10m_max,"
                + "wind_gusts_10m_max"
                + "&past_days=" + PAST_DAYS
                + "&forecast_days=5"
                + "&timezone=" + enc(tz);

        JSONObject backend = null;
        JSONObject open = null;
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<JSONObject> backendFuture = pool.submit(() -> {
                try {
                    return new JSONObject(httpGet(context, backendUrl, 7000));
                } catch (Exception e) {
                    return null;
                }
            });
            Future<JSONObject> openFuture = pool.submit(() -> {
                try {
                    return new JSONObject(httpGet(context, openUrl, 7000));
                } catch (Exception e) {
                    return null;
                }
            });
            long deadline = System.currentTimeMillis() + 9000L;
            try {
                backend = backendFuture.get(
                        Math.max(1L, deadline - System.currentTimeMillis()),
                        TimeUnit.MILLISECONDS);
            } catch (Exception ignored) {
                /* fallback Open-Meteo */
            }
            try {
                open = openFuture.get(
                        Math.max(1L, deadline - System.currentTimeMillis()),
                        TimeUnit.MILLISECONDS);
            } catch (Exception ignored) {
                /* il backend potrebbe essere sufficiente */
            }
        } finally {
            pool.shutdownNow();
        }

        if (backend == null && open == null) {
            throw new IOException("Dati meteo non disponibili");
        }
        return buildWeatherJson(backend, open);
    }

    private static String buildWeatherJson(JSONObject backend, JSONObject open)
            throws Exception {
        Map<String, Hour> byTime = new TreeMap<>();
        Map<String, Day> byDate = new TreeMap<>();
        String generatedAt = null;

        if (backend != null) {
            String rawGenerated = backend.optString("generated_at", "");
            if (!rawGenerated.isEmpty()) generatedAt = rawGenerated;
            JSONArray hourly = backend.optJSONArray("hourly");
            if (hourly != null) {
                for (int i = 0; i < hourly.length(); i++) {
                    JSONObject o = hourly.optJSONObject(i);
                    if (o == null) continue;
                    String rawTime = o.optString("time", "");
                    double temp = o.optDouble("temperature", Double.NaN);
                    if (rawTime.length() < 16 || !Double.isFinite(temp)) continue;
                    try {
                        String key = rawTime.substring(0, 16);
                        Hour h = new Hour();
                        h.time = LocalDateTime.parse(key, KEY_FORMAT);
                        h.temp = temp;
                        JSONObject condition = o.optJSONObject("condition");
                        h.icon = condition != null
                                ? condition.optString("icon", "🌡️")
                                : "🌡️";
                        h.label = condition != null
                                ? condition.optString("label", "")
                                : "";
                        double precip = o.optDouble("precip_prob", Double.NaN);
                        h.hasPrecip = Double.isFinite(precip);
                        h.precip = h.hasPrecip ? precip : 0.0;
                        byTime.put(key, h);
                    } catch (Exception ignored) {
                        /* salta righe non valide */
                    }
                }
            }
        }

        if (backend != null) {
            JSONArray daily = backend.optJSONArray("daily");
            if (daily != null) {
                for (int i = 0; i < daily.length(); i++) {
                    JSONObject o = daily.optJSONObject(i);
                    if (o == null) continue;
                    String date = o.optString("date", "");
                    if (date.length() < 10) continue;
                    Day d = new Day();
                    d.date = date;
                    d.tmax = o.optDouble("temp_max", Double.NaN);
                    d.tmin = o.optDouble("temp_min", Double.NaN);
                    d.precipProb = o.optDouble("precip_prob", Double.NaN);
                    d.code = o.optDouble("weather_code", Double.NaN);
                    byDate.put(date, d);
                }
            }
        }

        if (open != null) {
            JSONObject hourly = open.optJSONObject("hourly");
            if (hourly != null) {
                JSONArray times = hourly.optJSONArray("time");
                JSONArray temps = hourly.optJSONArray("temperature_2m");
                JSONArray codes = hourly.optJSONArray("weather_code");
                JSONArray precips = hourly.optJSONArray("precipitation_probability");
                int count = times == null ? 0 : times.length();
                for (int i = 0; i < count; i++) {
                    String rawTime = times.optString(i, "");
                    if (rawTime.length() < 16) continue;
                    String key = rawTime.substring(0, 16);
                    if (byTime.containsKey(key)) continue;
                    double temp = temps != null
                            ? temps.optDouble(i, Double.NaN)
                            : Double.NaN;
                    if (!Double.isFinite(temp)) continue;
                    try {
                        Hour h = new Hour();
                        h.time = LocalDateTime.parse(key, KEY_FORMAT);
                        h.temp = temp;
                        int code = codes != null
                                ? (int) Math.round(codes.optDouble(i, -1))
                                : -1;
                        String[] condition = conditionForWmo(code);
                        h.label = condition[0];
                        h.icon = condition[1];
                        if (precips != null) {
                            double precip = precips.optDouble(i, Double.NaN);
                            h.hasPrecip = Double.isFinite(precip);
                            h.precip = h.hasPrecip ? precip : 0.0;
                        }
                        byTime.put(key, h);
                    } catch (Exception ignored) {
                        /* salta righe non valide */
                    }
                }
            }

            JSONObject daily = open.optJSONObject("daily");
            if (daily != null) {
                JSONArray times = daily.optJSONArray("time");
                JSONArray tmaxs = daily.optJSONArray("temperature_2m_max");
                JSONArray tmins = daily.optJSONArray("temperature_2m_min");
                JSONArray precipSums = daily.optJSONArray("precipitation_sum");
                JSONArray precipProbs = daily.optJSONArray("precipitation_probability_max");
                JSONArray codes = daily.optJSONArray("weather_code");
                JSONArray winds = daily.optJSONArray("wind_speed_10m_max");
                JSONArray gusts = daily.optJSONArray("wind_gusts_10m_max");
                int count = times == null ? 0 : times.length();
                for (int i = 0; i < count; i++) {
                    String date = times.optString(i, "");
                    if (date.length() < 10) continue;
                    Day d = new Day();
                    d.date = date;
                    d.tmax = arrayDouble(tmaxs, i);
                    d.tmin = arrayDouble(tmins, i);
                    d.precipSum = arrayDouble(precipSums, i);
                    d.precipProb = arrayDouble(precipProbs, i);
                    d.code = arrayDouble(codes, i);
                    d.windMax = arrayDouble(winds, i);
                    d.windGust = arrayDouble(gusts, i);
                    byDate.put(date, d);
                }
            }
        }

        if (byTime.isEmpty()) throw new IOException("Nessun dato orario");

        if (generatedAt == null || generatedAt.length() < 13) {
            generatedAt = LocalDateTime.now()
                    .withMinute(0)
                    .withSecond(0)
                    .withNano(0)
                    .format(DateTimeFormatter.ISO_LOCAL_DATE_TIME);
        }

        JSONObject out = new JSONObject();
        out.put("generated_at", generatedAt);
        JSONArray hourlyOut = new JSONArray();
        for (Hour h : byTime.values()) {
            JSONObject o = new JSONObject();
            o.put("time", h.time.format(KEY_FORMAT));
            o.put("temperature", h.temp);
            o.put("icon", h.icon);
            o.put("label", h.label);
            if (h.hasPrecip) o.put("precip_prob", h.precip);
            hourlyOut.put(o);
        }
        out.put("hourly", hourlyOut);
        JSONArray dailyOut = new JSONArray();
        for (Day d : byDate.values()) {
            JSONObject o = new JSONObject();
            o.put("date", d.date);
            putFinite(o, "tmax", d.tmax);
            putFinite(o, "tmin", d.tmin);
            putFinite(o, "precip_sum", d.precipSum);
            putFinite(o, "precip_prob", d.precipProb);
            putFinite(o, "weather_code", d.code);
            putFinite(o, "wind_max", d.windMax);
            putFinite(o, "gust_max", d.windGust);
            dailyOut.put(o);
        }
        out.put("daily", dailyOut);
        return out.toString();
    }

    private static double arrayDouble(JSONArray arr, int i) {
        if (arr == null || i < 0 || i >= arr.length()) return Double.NaN;
        return arr.optDouble(i, Double.NaN);
    }

    private static void putFinite(JSONObject o, String key, double value)
            throws Exception {
        if (Double.isFinite(value)) o.put(key, value);
    }

    private static String commentFor(Context context, WeatherData data) {
        if (data == null || data.byDate == null || data.byDate.isEmpty()) return "";
        String tz = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(PREF_LOC_TZ, "");
        ZoneId zone = ZoneId.systemDefault();
        if (tz != null && !tz.isEmpty()) {
            try {
                zone = ZoneId.of(tz);
            } catch (Exception ignored) {
                /* usa il fuso del dispositivo */
            }
        }
        ZonedDateTime now = ZonedDateTime.now(zone);
        LocalDate today = now.toLocalDate();
        boolean morning = now.getHour() < 12;
        DateMode mode = new DateMode();
        mode.morning = morning;
        mode.target = data.byDate.get((morning ? today : today.plusDays(1)).toString());
        mode.ref = data.byDate.get((morning ? today.minusDays(1) : today).toString());
        if (mode.target == null) return "";
        return buildComment(mode);
    }

    private static class DateMode {
        boolean morning;
        Day target;
        Day ref;
    }

    private static String buildComment(DateMode mode) {
        List<String> parts = new ArrayList<>();
        String refLabel = mode.morning ? "ieri" : "oggi";

        if (finite(mode.target.tmax) && mode.target.tmax >= 32) {
            parts.add("possibile ondata di calore, prepara l'acqua");
        }

        boolean suppressFrost = snow(mode.target) || freezingRain(mode.target);
        if (!suppressFrost && finite(mode.target.tmin) && mode.target.tmin <= 0) {
            double refMin = mode.ref != null ? mode.ref.tmin : Double.NaN;
            if (!finite(refMin) || refMin > 0 || mode.target.tmin <= -2) {
                parts.add("rischio gelo, copriti bene");
            }
        }

        double targetAvg = avgTemp(mode.target);
        double refAvg = mode.ref != null ? avgTemp(mode.ref) : Double.NaN;
        if (finite(targetAvg) && finite(refAvg)) {
            double delta = targetAvg - refAvg;
            if (Math.abs(delta) >= 3) {
                String sign = delta > 0 ? "+" : "-";
                parts.add((delta > 0
                        ? "qualche grado in più rispetto a "
                        : "qualche grado in meno rispetto a ")
                        + refLabel + " (" + sign + Math.round(Math.abs(delta)) + "°)");
            }
        }

        String precip = precipPart(mode.target, mode.ref, mode.morning);
        if (!precip.isEmpty()) parts.add(precip);

        String wind = windPart(mode.target, mode.ref);
        if (!wind.isEmpty()) parts.add(wind);

        if (parts.isEmpty()) {
            return "Giornata simile alla precedente: nessuna sorpresa in vista! 😊";
        }
        String joined;
        if (parts.size() == 1) {
            joined = parts.get(0);
        } else if (parts.size() == 2) {
            joined = parts.get(0) + " e " + parts.get(1);
        } else {
            joined = parts.get(0);
            for (int i = 1; i < parts.size() - 1; i++) {
                joined += ", " + parts.get(i);
            }
            joined += " e " + parts.get(parts.size() - 1);
        }
        return (mode.morning ? "Oggi" : "Domani")
                + " in programma: " + joined + ". " + emojiFor(joined);
    }

    private static String emojiFor(String text) {
        if (text.contains("neve")) return "❄️";
        if (text.contains("gelata")) return "🧊";
        if (text.contains("temporal")) return "⛈️";
        if (text.contains("pioggia") || text.contains("piovoso") || text.contains("goccia")) {
            return "☔";
        }
        if (text.contains("calore")) return "☀️";
        if (text.contains("gelo")) return "🧣";
        if (text.contains("raffiche") || text.contains("vento")) return "💨";
        if (text.contains("asciutta")) return "🌤️";
        if (text.contains("in più")) return "😎";
        if (text.contains("in meno")) return "🧥";
        return "😊";
    }

    private static String precipPart(Day target, Day ref, boolean morning) {
        String refLabel = morning ? "ieri" : "oggi";
        if (snow(target)) return "possibile neve, tira fuori il cappotto";
        if (freezingRain(target)) return "possibile pioggia gelata, occhio al ghiaccio";
        if (storm(target)) {
            if (finite(target.precipProb) && target.precipProb >= 65
                    || finite(target.precipSum) && target.precipSum >= 5) {
                return "temporali probabili, ombrello d'obbligo";
            }
            return "possibile temporale, meglio l'ombrello";
        }
        if (rain(target)) {
            boolean likely = (finite(target.precipProb) && target.precipProb >= 65)
                    || (finite(target.precipSum) && target.precipSum >= 5);
            if (likely) return "pioggia probabile, ombrello in borsa";
            if (finite(target.precipSum) && finite(ref == null ? Double.NaN : ref.precipSum)
                    && target.precipSum >= 2
                    && target.precipSum >= ref.precipSum * 1.5 + 1) {
                return "più piovoso di " + refLabel + ", qualche goccia in più";
            }
            return "possibile pioggia, meglio un ombrello";
        }
        if (finite(target.precipProb) && target.precipProb >= 35) {
            return "possibile pioggia, meglio un ombrello";
        }
        if (finite(target.precipSum) && finite(ref == null ? Double.NaN : ref.precipSum)
                && target.precipSum >= 2
                && target.precipSum >= ref.precipSum * 1.5 + 1) {
            return "più piovoso di " + refLabel + ", qualche goccia in più";
        }
        if (finite(target.precipSum) && finite(ref == null ? Double.NaN : ref.precipSum)
                && ref.precipSum >= 2 && target.precipSum * 2 <= ref.precipSum) {
            return "giornata più asciutta, goditela";
        }
        return "";
    }

    private static String windPart(Day target, Day ref) {
        boolean strongWind = finite(target.windMax) && target.windMax >= 30;
        boolean strongGust = finite(target.windGust) && target.windGust >= 50;
        boolean stronger = finite(target.windMax) && finite(ref == null ? Double.NaN : ref.windMax)
                && target.windMax - ref.windMax >= 10;
        boolean strongerGust = finite(target.windGust) && finite(ref == null ? Double.NaN : ref.windGust)
                && target.windGust - ref.windGust >= 15;
        boolean refCalm = ref == null
                || !(finite(ref.windMax) && ref.windMax >= 30 || finite(ref.windGust) && ref.windGust >= 50);
        if (!(strongWind || strongGust)) return "";
        if (!(stronger || strongerGust || refCalm)) return "";
        if (finite(target.windGust) && target.windGust >= 65) {
            return "raffiche molto forti, meglio stare al riparo";
        }
        if (strongGust) return "raffiche forti, tieni fermo il cappello";
        return "vento forte, tieni fermo il cappello";
    }

    private static boolean snow(Day d) {
        int code = codeOf(d);
        boolean wetEnough = finite(d.precipProb) && d.precipProb >= 25
                || finite(d.precipSum) && d.precipSum >= 0.3;
        if (isSnowCode(code) && wetEnough) return true;
        return !isDryCode(code) && finite(d.precipProb) && d.precipProb >= 50
                && finite(d.tmax) && d.tmax <= 2;
    }

    private static boolean freezingRain(Day d) {
        int code = codeOf(d);
        return code == 56 || code == 57 || code == 66 || code == 67;
    }

    private static boolean storm(Day d) {
        int code = codeOf(d);
        return code == 95 || code == 96 || code == 99;
    }

    private static boolean rain(Day d) {
        int code = codeOf(d);
        if ((code >= 51 && code <= 67 && code != 56 && code != 57
                && code != 66 && code != 67)
                || (code >= 80 && code <= 82)) return true;
        return (finite(d.precipProb) && d.precipProb >= 50)
                || (finite(d.precipSum) && d.precipSum >= 1);
    }

    private static int codeOf(Day d) {
        return finite(d.code) ? (int) Math.round(d.code) : -1;
    }

    private static boolean isSnowCode(int code) {
        return code == 71 || code == 73 || code == 75 || code == 77
                || code == 85 || code == 86;
    }

    private static boolean isDryCode(int code) {
        return code == 0 || code == 1 || code == 2 || code == 3
                || code == 45 || code == 48;
    }

    private static double avgTemp(Day d) {
        if (finite(d.tmax) && finite(d.tmin)) return (d.tmax + d.tmin) / 2.0;
        if (finite(d.tmax)) return d.tmax;
        if (finite(d.tmin)) return d.tmin;
        return Double.NaN;
    }

    private static boolean finite(double value) {
        return !Double.isNaN(value) && !Double.isInfinite(value);
    }

    private static String[] conditionForWmo(int code) {
        switch (code) {
            case 0:
                return new String[]{"Sereno", "☀️"};
            case 1:
                return new String[]{"Prevalentemente sereno", "🌤️"};
            case 2:
                return new String[]{"Parzialmente nuvoloso", "⛅"};
            case 3:
                return new String[]{"Coperto", "☁️"};
            case 45:
            case 48:
                return new String[]{"Nebbia", "🌫️"};
            case 51:
            case 53:
            case 55:
                return new String[]{"Pioggerellina", "🌦️"};
            case 56:
            case 57:
                return new String[]{"Pioggerellina gelata", "🌧️"};
            case 61:
                return new String[]{"Pioggia debole", "🌦️"};
            case 63:
                return new String[]{"Pioggia moderata", "🌧️"};
            case 65:
            case 66:
            case 67:
                return new String[]{"Pioggia", "🌧️"};
            case 71:
            case 73:
            case 77:
                return new String[]{"Neve", "🌨️"};
            case 75:
            case 86:
                return new String[]{"Neve forte", "❄️"};
            case 80:
                return new String[]{"Rovesci deboli", "🌦️"};
            case 81:
            case 82:
                return new String[]{"Rovesci", "🌧️"};
            case 85:
                return new String[]{"Rovesci di neve", "🌨️"};
            case 95:
            case 96:
            case 99:
                return new String[]{"Temporale", "⛈️"};
            default:
                return new String[]{"Variabile", "🌤️"};
        }
    }

    private static String httpGet(Context context, String urlString, int timeoutMs)
            throws IOException {
        String apiKey = null;
        if (urlString.startsWith(BASE_URL + "/")) {
            apiKey = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .getString(PREF_API_KEY, "");
        }
        return httpGetRaw(urlString, timeoutMs, apiKey);
    }

    private static String httpGetRaw(String urlString, int timeoutMs, String apiKey)
            throws IOException {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(urlString);
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(Math.min(timeoutMs, 4000));
            connection.setReadTimeout(timeoutMs);
            connection.setInstanceFollowRedirects(true);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("User-Agent", "MassiMeteo-Android/1.0");
            if (apiKey != null && !apiKey.isEmpty()) {
                connection.setRequestProperty("X-API-Key", apiKey);
            }
            int code = connection.getResponseCode();
            InputStream stream = code >= 200 && code < 300
                    ? connection.getInputStream()
                    : connection.getErrorStream();
            String body = readStream(stream);
            if (code < 200 || code >= 300) {
                String excerpt = body.length() > 140 ? body.substring(0, 140) : body;
                throw new IOException("HTTP " + code + ": " + excerpt);
            }
            return body;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static String readStream(InputStream stream) throws IOException {
        if (stream == null) return "";
        try (InputStream in = stream;
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static String readCache(Context context) {
        try (FileInputStream in = context.openFileInput(CACHE_FILE)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int read;
            while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (Exception ignored) {
            return null;
        }
    }

    private static void saveCache(Context context, String json) throws IOException {
        try (FileOutputStream out = context.openFileOutput(CACHE_FILE, Context.MODE_PRIVATE)) {
            out.write(json.getBytes(StandardCharsets.UTF_8));
        }
    }

    private static String enc(String value) throws UnsupportedEncodingException {
        return URLEncoder.encode(value == null ? "" : value, "UTF-8");
    }
}
