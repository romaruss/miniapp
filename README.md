# Miniapp

Container Docker che raccoglie più webapp sotto un'unica istanza FastAPI, esposto tramite Traefik.

App attualmente incluse:

| App | URL | Descrizione |
|-----|-----|-------------|
| Pollini | `/pollini` | Monitoraggio pollini a Rivoli (TO), diario allergia con confronto anni, grafico storico, endpoint Home Assistant |
| MassiMeteo | `/meteo` | Previsioni ora per ora per più giorni con media di 3 fonti, preferiti, PWA installabile e widget |

La pagina iniziale `/` mostra i collegamenti alle app.

## Stack

- Python 3.12 + FastAPI + Uvicorn
- SQLAlchemy async + SQLite (`/app/data/miniapp.db`)
- APScheduler per l'aggiornamento giornaliero dei pollini (07:30, `Europe/Rome`)
- Rete Docker esterna `t3_proxy` + label Traefik (`miniapp-rtr-ext`, `miniapp-rtr-local`, `miniapp-svc`)

## Avvio

```sh
cp .env.example .env
# modifica APP_SECRET_KEY e DOMAINNAME_1 se necessario
docker compose up -d --build
```

Host esposti da Traefik:

- esterno: `miniapp.${DOMAINNAME_1}` (entrypoint `websecure`, middleware `chain-external@file`)
- locale: `miniapp.casaml` (entrypoint `weblocal`, middleware `local-network-only@file`)

Accesso diretto per test: `http://localhost:${HOST_PORT:-8088}/`.

## Cloudflare Pages (`miniapp.pages.dev`)

Il frontend statico (landing, Pollini e MassiMeteo) viene pubblicato su Cloudflare Pages tramite `scripts/build-pages.mjs`, che crea `dist/` con le route `/`, `/pollini/`, `/pollini/quick`, `/meteo/`, `/meteo/widget`, `/meteo/sw.js` e gli asset statici.

Poiché FastAPI/SQLite/APScheduler non girano su Cloudflare Pages, le chiamate `/pollini/api/*` e `/meteo/api/*` vengono inoltrate dal middleware `functions/_middleware.js` al backend Docker tramite la variabile `BACKEND_ORIGIN` (default `https://miniapp.romaruss.freeddns.org`, configurabile in `wrangler.toml` o dalla dashboard Pages).

Deploy manuale:

```sh
node scripts/build-pages.mjs
npx wrangler pages deploy dist --project-name=miniapp --branch=main
```

Il workflow `.github/workflows/deploy-pages.yml` pubblica automaticamente su push in `main` se nel repository GitHub sono presenti i secret `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`.

### Autenticazione Cloudflare Pages

L'accesso al sito è protetto da password tramite Cloudflare Pages Functions (`functions/_middleware.js`), senza Cloudflare Access:

- `/login` mostra la pagina di accesso; la password è verificata contro l'hash PBKDF2 `SITE_PASSWORD_HASH`;
- dopo il login viene impostato il cookie `miniapp_session` (`HttpOnly`, `Secure`, `SameSite=Lax`, 30 giorni) firmato HMAC-SHA256 con `SESSION_SECRET`;
- tutte le pagine, gli asset e le API `/meteo/api/*` e `/pollini/api/*` richiedono una sessione valida oppure, per i client automatici, `X-API-Key`/`Authorization: Bearer` uguale a `WIDGET_API_KEY`;
- `/api/auth/token` restituisce `WIDGET_API_KEY` solo a una sessione autenticata (usato dalla WebView Android per sincronizzare il widget nativo);
- `/logout` e `POST /api/auth/logout` cancellano il cookie; `/health` resta pubblico.

I secret necessari per Pages sono `SITE_PASSWORD_HASH`, `SESSION_SECRET` e `WIDGET_API_KEY`. Per generarli:

```sh
node scripts/generate-auth-secrets.mjs
```

Gli stessi valori vanno salvati come secret GitHub (`SITE_PASSWORD_HASH`, `SESSION_SECRET`, `WIDGET_API_KEY`): il workflow di deploy li sincronizza nel progetto Cloudflare Pages con `wrangler pages secret put`. Per Home Assistant e altri client automatici usare `WIDGET_API_KEY` come `X-API-Key`.

## Pollini (`/pollini`)

Codice importato da `romaruss/pollini-tracker` e adattato all'installazione multi-app:

- tutte le API e gli asset sono spostati sotto `/pollini` (es. `/pollini/api/pollen/`, `/pollini/static/`);
- Chart.js è servito localmente (nessuna dipendenza CDN);
- corretto il fuso orario: "oggi" è calcolato in `Europe/Rome` anche lato frontend;
- corrette le label Traefik (il middleware era applicato a un router inesistente);
- l'autenticazione è opzionale: se `APP_SECRET_KEY` è impostata viene chiesta la chiave, altrimenti l'app è aperta;
- aggiunta la gestione del periodo del grafico nelle impostazioni;
- nuovo grafico **Percepito — confronto anni**: sovrappone il livello dei sintomi percepiti di quest'anno con quello degli anni scorsi, allineati per mese/giorno (gen–dic), con legenda interattiva;
- endpoint Home Assistant: `/pollini/api/ha/status` e `/pollini/api/ha/daily-status`.

Endpoint principali:

- `GET /pollini/api/pollen/` — letture pollini
- `POST /pollini/api/pollen/refresh` — aggiornamento manuale
- `GET/POST /pollini/api/diary/` — diario sintomi
- `GET/PUT /pollini/api/settings/` — pollini monitorati e giorni grafico
- `GET /pollini/api/ha/status` — stato semaforico per Home Assistant
- `/pollini/quick` — pagina rapida

## MassiMeteo (`/meteo`)

Funzionalità:

- rilevamento automatico della posizione all'apertura: geolocalizzazione browser e, se negata/non disponibile (es. senza HTTPS), fallback su posizione approssimativa via IP (`ipwho.is`), poi ultimo luogo/preferito;
- ricerca località con geocoding Open-Meteo e reverse geocoding Nominatim;
- preferiti salvati nel database (aggiunta/rimozione, fino a 30);
- condizioni attuali: temperatura, percepita, descrizione, max/min di oggi, probabilità precipitazioni, umidità, vento;
- previsioni ora per ora esplorabili per giorno: schede dei giorni successivi (oggi + prossimi 4 giorni) e righe giornaliere cliccabili, con temperatura, percepita, probabilità di precipitazioni, icona/condizione;
- previsioni giornaliere: massima, minima, probabilità di precipitazioni;
- media dei dati delle fonti attive, ora per ora e per giorno;
- impostazioni per attivare/disattivare ciascuna fonte;
- **PWA installabile su Android** (manifest, icone, service worker per la shell): pulsante `📲 Installa` nell'app oppure menu del browser → "Installa app";
- **widget meteo** su `/meteo/widget`: pagina compatta con posizione rilevata automaticamente, condizioni di oggi e prossimi 3 giorni, aggiornamento automatico ogni 10 minuti e scorciatoia nel manifest;
- **app Android + widget nativo 4×1** in `android/`: wrapper WebView di MassiMeteo e widget home screen con temperatura, icona/condizione, commento outlook e navigazione tra ore e giorni. Il widget usa i dati aggregati del backend per oggi e i giorni successivi e Open-Meteo per i due giorni precedenti.
- **commento outlook** in app e widget: di mattina confronta oggi con ieri, dal pomeriggio confronta domani con oggi e segnala variazioni di temperatura, pioggia/neve/gelo, ondate di calore e vento.

### App Android e widget nativo 4×1

Il progetto Android si trova in `android/` (Java, Gradle, nessuna dipendenza esterna oltre all'SDK Android).

- il widget è progettato per **4 colonne × 1 riga**;
- mostra l'ora selezionata con temperatura, condizione e probabilità di precipitazioni;
- **▲ / ▼** cambiano giorno (ieri, oggi, domani e fino a 2 giorni precedenti / 4 successivi);
- **◀ / ▶** cambiano ora (anche attraversando la mezzanotte);
- il tocco sul centro apre MassiMeteo;
- la posizione è automatica: ultima posizione Android (se il permesso è concesso), altrimenti IP tramite `/meteo/api/locate` o `ipwho.is`, con fallback all'ultima località salvata nell'app;
- i dati vengono aggiornati periodicamente e all'apertura dell'app; la chiave API inserita nella WebView viene condivisa con il widget.

> Nota tecnica: i widget di sistema Android (`RemoteViews`/Glance) non supportano gesti di swipe bidirezionali (orizzontale + verticale); per questo la navigazione nel widget 4×1 usa le frecce. Uno swipe libero richiederebbe un overlay flottante con permesso "visualizza sopra altre app" oppure un launcher personalizzato.

Per generare l'APK debug:

```sh
gradle -p android assembleDebug
```

L'APK si trova in `android/app/build/outputs/apk/debug/app-debug.apk`. Il workflow `.github/workflows/android-widget.yml` lo compila automaticamente su push che modificano `android/` e lo carica come artifact `massimeteo-android-debug`.

### Fonti meteo

Tutte e tre funzionano senza chiave API:

1. **Open-Meteo** — `api.open-meteo.com` (temperatura, percepita, precipitazioni, codice meteo)
2. **MET Norway** — `api.met.no` (temperatura, umidità, vento; percepita calcolata con wind chill/heat index)
3. **wttr.in** — `wttr.in` (dati WorldWeatherOnline, interpolati da 3h a 1h)

Le fonti attive vengono interrogate in parallelo; per ogni ora i valori disponibili vengono mediati (temperatura, percepita, precipitazioni, umidità, vento) e la condizione meteo è la più frequente. Anche massime/minime giornaliere sono mediate tra le fonti disponibili.

I dati sono in cache in memoria per `WEATHER_CACHE_TTL` secondi (default 600). Il pulsante 🔄 forza l'aggiornamento.

Endpoint:

- `GET /meteo/api/weather?lat=&lon=&tz=&name=` — previsioni aggregate (parametro `refresh=true` per bypassare la cache)
- `GET /meteo/api/geocode?q=` — ricerca località
- `GET /meteo/api/reverse?lat=&lon=` — nome località da coordinate
- `GET /meteo/api/locate` — posizione approssimativa via IP (fallback geolocalizzazione)
- `GET/POST /meteo/api/favorites` — elenco/aggiunta preferiti
- `DELETE /meteo/api/favorites/{id}` — rimozione preferito
- `GET/PUT /meteo/api/settings` — fonti attive
- `GET /meteo/widget` — pagina widget compatta (oggi + prossimi 3 giorni, posizione automatica)
- `GET /meteo/sw.js` — service worker PWA (scope `/meteo/`)
- `GET /meteo/static/manifest.json` — manifest PWA

> Nota: la geolocalizzazione del browser richiede HTTPS (il dominio esterno Traefik va bene) oppure `localhost`. Su HTTPS Firefox/Chrome chiedono il permesso di posizione all'apertura e al pulsante **📍 La mia posizione**; se il permesso è negato l'app indica come riattivarlo e usa la posizione approssimativa via IP tramite `/meteo/api/locate`.

## Struttura

```
app/
  main.py                 # istanza FastAPI, mount delle app e lifespan
  core/                   # database, modelli, auth, settings, timezone
  apps/
    pollini/              # scraper, router e statici di Pollini
    meteo/                # provider, servizio di aggregazione, router e statici
  static/index.html       # landing con i link alle app
```

Per aggiungere una nuova app: creare `app/apps/<nome>/` con router e statici, montarla in `app/main.py` sotto `/<nome>` e aggiungere la card nella landing.
