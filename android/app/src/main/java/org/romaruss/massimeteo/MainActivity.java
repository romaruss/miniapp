package org.romaruss.massimeteo;

import android.Manifest;
import android.app.Activity;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.GeolocationPermissions;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;
import org.json.JSONTokener;

public class MainActivity extends Activity {
    private static final int REQ_LOCATION = 1001;

    private WebView webView;
    private String pendingGeoOrigin;
    private GeolocationPermissions.Callback pendingGeoCallback;
    private boolean locationPermissionInFlight;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        webView = findViewById(R.id.webview);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                syncWidgetPrefs();
                view.postDelayed(() -> {
                    if (webView != null) syncWidgetPrefs();
                }, 1500);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(
                    String origin, GeolocationPermissions.Callback callback) {
                if (hasLocationPermission()) {
                    callback.invoke(origin, true, false);
                    return;
                }
                pendingGeoOrigin = origin;
                pendingGeoCallback = callback;
                if (!locationPermissionInFlight) {
                    locationPermissionInFlight = true;
                    requestPermissions(
                            new String[]{
                                    Manifest.permission.ACCESS_FINE_LOCATION,
                                    Manifest.permission.ACCESS_COARSE_LOCATION
                            },
                            REQ_LOCATION);
                }
            }
        });

        if (savedInstanceState == null) {
            webView.loadUrl(MeteoWidgetProvider.BASE_URL + "/meteo/");
        } else {
            webView.restoreState(savedInstanceState);
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_LOCATION) return;
        locationPermissionInFlight = false;
        if (pendingGeoCallback == null) return;
        String origin = pendingGeoOrigin;
        GeolocationPermissions.Callback callback = pendingGeoCallback;
        pendingGeoOrigin = null;
        pendingGeoCallback = null;
        callback.invoke(origin, hasLocationPermission(), false);
    }

    private void syncWidgetPrefs() {
        if (webView == null || webView.getUrl() == null) return;
        String script = "(function(){try{return JSON.stringify({key:localStorage.getItem('miniapp_api_key')||'',loc:localStorage.getItem('meteo_last_location')||''});}catch(e){return '';}})()";
        webView.evaluateJavascript(script, value -> {
            if (value == null || value.equals("null")) return;
            try {
                Object decoded = new JSONTokener(value).nextValue();
                if (!(decoded instanceof String) || ((String) decoded).isEmpty()) return;
                JSONObject payload = new JSONObject((String) decoded);
                SharedPreferences prefs = getSharedPreferences(
                        MeteoWidgetProvider.PREFS, MODE_PRIVATE);
                SharedPreferences.Editor editor = prefs.edit();

                if (!payload.isNull("key")) {
                    editor.putString(
                            MeteoWidgetProvider.PREF_API_KEY,
                            payload.optString("key", ""));
                }

                if (!payload.isNull("loc")) {
                    String rawLoc = payload.optString("loc", "");
                    if (!rawLoc.isEmpty()) {
                        JSONObject loc = new JSONObject(rawLoc);
                        double lat = loc.optDouble("lat", Double.NaN);
                        double lon = loc.optDouble("lon", Double.NaN);
                        if (Double.isFinite(lat) && Double.isFinite(lon)) {
                            editor.putString(
                                    MeteoWidgetProvider.PREF_LOC_LAT, String.valueOf(lat));
                            editor.putString(
                                    MeteoWidgetProvider.PREF_LOC_LON, String.valueOf(lon));
                            editor.putString(
                                    MeteoWidgetProvider.PREF_LOC_NAME,
                                    loc.optString("name", "Posizione"));
                            editor.putString(
                                    MeteoWidgetProvider.PREF_LOC_TZ,
                                    loc.optString("timezone", "Europe/Rome"));
                        }
                    }
                }

                editor.apply();
                MeteoWidgetProvider.triggerRefreshAll(getApplicationContext());
            } catch (Exception ignored) {
                /* localStorage non disponibile o valore non JSON */
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            syncWidgetPrefs();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            syncWidgetPrefs();
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
