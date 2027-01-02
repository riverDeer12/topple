# Topple — tehnička dokumentacija

Stanje koda na dan 2026-12-09. Dokument opisuje ono što je u repozitoriju; planovi i ideje su u `docs/DESIGN.md`. Vrijednosti tajni, ključeva i ID-jeva namjerno nisu navedene, samo nazivi postavki i datoteka.

## Sadržaj

1. [Pregled](#1-pregled)
2. [Arhitektura](#2-arhitektura)
3. [Podatkovni model](#3-podatkovni-model)
4. [Moduli](#4-moduli)
5. [Pozadinski poslovi i integracije](#5-pozadinski-poslovi-i-integracije)
6. [Konfiguracija](#6-konfiguracija)
7. [Build i deploy](#7-build-i-deploy)
8. [Testovi](#8-testovi)
9. [Poznata ograničenja i nalazi](#9-poznata-ograničenja-i-nalazi)

---

## 1. Pregled

### Svrha

Topple je klizna slagalica s gravitacijom: igrač pomiče blokove lijevo ili desno, sve što nema oslonac padne, a cilj je dovesti crveni blok do izlaza na desnom rubu u što manje poteza. Igra postoji kao web igra, iOS i Android aplikacija (ljuske oko iste web igre) te paket za portale CrazyGames i itch.io.

### Korisnici

| Korisnik | Što koristi |
|---|---|
| Gost | igra bez računa, ograničenja `GUEST` iz `web/content.js` (prvih 10 razina, 10 beskonačnih zagonetki, dnevna); anonimni ID u `localStorage` |
| Prijavljeni igrač | račun (korisničko ime/e-mail + lozinka, Google, Apple), ljestvice, prijatelji, profil, izgledi, Topple Plus |
| Vlasnik (administrator) | `/admin` (statistika), `server/admin.js` na serveru |

Sučelje je na četiri jezika: `hr` (zadani), `en`, `it`, `de` (`web/i18n.js`, `LANGS`).

### Tehnologije i verzije

| Dio | Tehnologija | Verzija (iz manifesta / workflowa) |
|---|---|---|
| Web igra | čisti HTML/CSS/JS, bez build koraka i npm ovisnosti u pregledniku; Web Audio; Web Worker; Service Worker | — |
| API server | Node.js, `node:http` + `node:sqlite` (`DatabaseSync`), bez npm paketa | `engines.node >=22.5` (`package.json`); CI `node-version: 22` |
| Baza | SQLite (WAL), jedna datoteka | `PRAGMA user_version` = 13 |
| Hosting servera | Windows, IIS (URL Rewrite + ARR) ispred API-ja, NSSM servis | skripte `server/install.ps1`, `server/update.ps1` |
| iOS | SwiftUI + `WKWebView`, XcodeGen (`ios/project.yml`) | iOS deployment target `16.0`, `SWIFT_VERSION 5.0`, `MARKETING_VERSION 1.6`; SPM `GoogleMobileAds` od `12.0.0`, `GoogleUserMessagingPlatform` od `3.0.0`; CI `macos-15`, Xcode `latest-stable` |
| Android | Kotlin + `WebView` (`androidx.webkit`) | AGP `8.11.1`, Kotlin `2.2.0`, Gradle `8.14.3`, `compileSdk`/`targetSdk 36`, `minSdk 26`, Java 17; Play Billing `8.0.0`, `play-services-ads 24.4.0`, UMP `3.2.0`, `play-services-games-v2 20.1.2`, `app-update 2.1.0`, `review 2.0.2`, Credential Manager `1.5.0` |
| Alati | Node skripte u `tools/`; `make-video.js` treba Playwright i ffmpeg | — |
| CI/CD | GitHub Actions (`actions/checkout@v4`, `setup-node@v4`, `deploy-pages@v4` …) | 6 workflowa u `.github/workflows/` |

### Struktura repozitorija

| Putanja | Sadržaj |
|---|---|
| `web/` | igra (`igra.html`), početna (`index.html`), logika (`core.js`), generator (`gen.js`, `gen-worker.js`), podaci (`levels.js`, `puzzles.js`), tekstovi (`content.js`, `i18n.js`), `theme.css`, `audio.js`, `config.js`, `sw.js`, pravne stranice, `vodic.html`, `o-igri.html`, `admin/index.html`, `web.config` (IIS) |
| `server/` | `server.js` (API), `admin.js` (CLI), `backup.js`, `gdrive.js`, `gdrive-auth.js`, `mail.js`, `push.js`, `apple.js`, `play.js`, `plus.js`, `install.ps1`, `update.ps1`, `README.md` |
| `tools/` | generatori (`generate-levels.js`, `generate-puzzles.js`), provjera (`verify-levels.js`), testovi (`test-*.js`), `package-portal.js`, `make-video.js` |
| `ios/` | `Topple/*.swift`, `project.yml`, `Topple.storekit`, alati za App Store Connect (`ios/tools/`), tekstovi i grafike |
| `android/` | `app/src/main/java/software/rdd/topple/*.kt`, Gradle, alati za Google Play (`android/tools/`), `PlayStore.md`, `store/` |
| `.github/` | workflowi i `scripts/store-status.js` |
| `docs/` | `DESIGN.md`, `PORTALS.md`, `social/`, ovaj dokument |

---

## 2. Arhitektura

### Ulazne točke

| Ulaz | Datoteka | Napomena |
|---|---|---|
| Početna stranica | `web/index.html` | tekst iz `content.js`; ljestvice i broj igrača uživo (`/api/leaderboard`, `/api/stats`); oznake App Storea i Google Playa iz `web/img/badges/` (službene, neizmijenjene, po jeziku); dok je Android u zatvorenom testu Google Play oznaka vodi na prijavu u test (`TOPPLE_ANDROID_TEST.optin`) s uputom i poveznicom na grupu testera |
| Igra | `web/igra.html` | sve u jednoj stranici: render, unos, izbornik, prijava, ljestvice, savjeti, reklame, podsjetnik |
| Administracija | `web/admin/index.html` | samo hrvatski, `noindex`; zove `/api/admin/login`, `/api/admin/stats`, `/api/admin/logout` |
| API | `server/server.js` | `npm run api`; sluša na `HOST:PORT` (zadano `127.0.0.1:8787`) |
| Admin CLI | `server/admin.js` | `node server/admin.js <naredba> [--db putanja]` |
| iOS aplikacija | `ios/Topple/ToppleApp.swift`, `WebGameView.swift` | `web/` u bundleu, posluženo na `topple://app/` (`BundleSchemeHandler`) |
| Android aplikacija | `android/.../MainActivity.kt` | `web/` kao assets, posluženo na `https://appassets.androidplatform.net/` |
| Portali | `tools/package-portal.js` | `igra.html` postaje `index.html`, `TOPPLE_PORTAL` u `config.js` |

### Tok podataka

```
             ┌──────────── web/ (igra.html, core.js, gen.js, levels.js, puzzles.js) ────────────┐
             │                                                                                  │
 preglednik (topple.rdd.software)   iOS WKWebView (topple://app)   Android WebView (appassets)   portal (CrazyGames / itch.io)
             │                         │ native({type})                │ native({type})            │
             │                         ▼                                ▼                           │
             │                   Swift (Ads, Store, SignIn,      Kotlin (Ads, Store, SignIn,        │
             │                   GameCenter, Review, Updates)    GamesServices, Review, Updates)    │
             └───────────────► fetch(TOPPLE_API + '/api/...') ◄────────────────────────────────────┘
                                          │
                       IIS (web.config: HTTPS redirect, /api/* → 127.0.0.1:8787)
                                          │
                               server/server.js  ── SQLite (topple.db)
                                   │   ├── replay poteza s web/core.js
                                   │   ├── Google/Apple JWKS, Apple /auth/token i /auth/revoke
                                   │   ├── Google Play Developer API (play.js)
                                   │   ├── Web Push servisi (push.js), SMTP (mail.js)
```

Server ponovno igra svako poslano rješenje istim `web/core.js` (`replay` u `server.js`); zagonetke dobiva iz `web/levels.js`, `web/puzzles.js` ili generira iz `web/gen.js` (`puzzle()`, s memorijskim cacheom `genCache`).

### Odabir API adrese (`web/config.js`)

- `TOPPLE_IN_APP` = `location.protocol === 'topple:'` ili postoji `window.ToppleAndroid`.
- `TOPPLE_API` = `https://topple.rdd.software` u aplikacijama i na portalima; `location.origin` kad je stranica na `topple.rdd.software`; inače prazno (igra radi bez servera: lokalna datoteka, GitHub Pages kopija).
- `TOPPLE_ADS` (web reklame), `TOPPLE_IOS_APP_ID` (Smart App Banner i značka), `TOPPLE_PLAY_LIVE` (značka Google Playa), `TOPPLE_ANDROID_TEST` (`join`, `optin`: poziv Android testerima na ekranu pobjede).
- U aplikacijama i na portalima `TOPPLE_ADS` se postavlja na prazno (bez web reklama).

### Prepoznavanje okruženja u igri (`web/igra.html`)

| Konstanta | Uvjet |
|---|---|
| `IOS_APP` | `topple:` protokol i `webkit.messageHandlers.topple` |
| `ANDROID_APP` | nije iOS i postoji `window.ToppleAndroid` (poruke idu kroz `ToppleAndroid.post(JSON)`) |
| `APP` | `IOS_APP` ili `ANDROID_APP` |
| `PORTAL` / `CG` | `window.TOPPLE_PORTAL` (`crazygames` / `itch`); `CG` učitava CrazyGames SDK v3 |

### Nativni most: poruke `native({type})`

| `type` | Polja | iOS (`WebGameView.swift`) | Android (`MainActivity.handle`) |
|---|---|---|---|
| `haptic` | `style`: `light` / `medium` / `success` | `Haptics.play` | `Haptics.play` |
| `share` | `text` | `Share.present` | `Share.present` |
| `remind` | `on`, `hour`, `solvedToday` | `Reminder.update` (lokalna obavijest) | `remind()` (WorkManager) |
| `gc` | napredak (zvjezdice, postignuća…) | `GameCenter.shared.report` | `GamesServices.report` (Play Games) |
| `plus` | `action`: `status` / `buy` / `restore` | `Store.shared.handle` (StoreKit 2) | `Store.handle` (Play Billing) |
| `signin` | `provider`: `apple` / `google`, `clientId` | `SignIn.shared.start` | `GoogleSignIn.start` / `AppleSignIn.start` |
| `ad` | `action`: `status` / `load` / `show` / `privacy` | `Ads.shared.handle` | `Ads.handle` |
| `review` | — | `Review.ask` (StoreKit) | `Review.ask` (In-App Review) |
| `update` | `action`: `check` / `open` / `install` | `Updates.handle` (iTunes lookup) | `install` → `Updates.install`, inače `Updates.check` |
| `store` | `data` (kopija `localStorage`) | `WebStore.save` — samo iOS (funkcija `mirror` u `igra.html`) | — |

### Povratni pozivi iz aplikacije u igru

| Funkcija | Što prima |
|---|---|
| `window.toppleSignedIn` | rezultat nativne prijave (`token`, `code`, `name` ili `verifier`); igra ga šalje na `/api/apple` ili `/api/google` |
| `window.topplePlus` | `{owned, price, play}`; iOS šalje i `jws` za `/api/plus` |
| `window.toppleAds` | `{ready, loading, privacy, result}` |
| `window.toppleUpdate` | `{store: true}` (iOS) ili `{ready: true}` (Android) — traka `updBar` |
| `window.toppleBack` | Android tipka Natrag: zatvara otvoreni prozor i vraća `true` |

### Autentikacija i sesije

- **Sesija po uređaju**: `POST /api/register`, `/api/login`, `/api/google`, `/api/apple`, `/api/reset` vraćaju `token` (24 nasumična bajta, base64url). U bazi je samo SHA-256 (`sessions.token_hash`). Klijent šalje `Authorization: Bearer <token>`; `userFrom()` traži sesiju i najviše jednom u 5 minuta upisuje `users.last_seen` i `users.platform`.
- **Lozinke**: scrypt (`N=16384, r=8, p=1`, 32 bajta, sol 16 bajtova), format `scrypt$<sol>$<hash>`; minimalno 6 znakova (`validPassword`).
- **Korisničko ime**: `NAME_RE` (2–16 znakova: slova, brojke, razmak, `_ . -`), jedinstveno bez obzira na velika/mala slova.
- **Google**: ID token (RS256) provjerava se s Googleovim JWKS-om (`verifyIdToken`), publika je `GOOGLE_CLIENT_ID` ili jedan od `GOOGLE_IOS_CLIENT_ID`. Android koristi web client ID dobiven iz `/api/config`.
- **Apple (iOS)**: `identityToken` za publiku `APPLE_BUNDLE_ID`; jednokratni `code` se mijenja za refresh token (`apple.js exchange`) i sprema u `users.apple_refresh` kao `<client ID> <token>`.
- **Apple (Android/web)**: `AppleSignIn.kt` otvara Appleovu stranicu (Custom Tab) sa `state` = SHA-256 tajne; Apple šalje `form_post` na `/api/apple/callback`, server provjeri token za `APPLE_SERVICE_ID`, čuva ga do 10 minuta u memoriji (`applePending`, najviše 1000) i preusmjeri na `software.rdd.topple://apple?state=…`; aplikacija zatim šalje `/api/apple {verifier}`.
- **Povezivanje računa** (`socialSignIn`): ako je igrač prijavljen, Google/Apple se poveže s njegovim računom; inače se traži vlasnik po `google_sub`/`apple_sub`, pa račun s istim potvrđenim e-mailom, pa se pravi novi (`freeName`).
- **Gost → račun**: kod registracije i prijave `linkGuest()` upisuje `guests.user_id` i prebacuje `plays.pid` iz `g<id>` u `u<id>`.
- **Administratori**: zasebna tablica `admins` i `admin_sessions`; sesija vrijedi 7 dana (`ADMIN_DAYS`); postavlja se samo s `admin.js set-admin` (lozinka najmanje 10 znakova).
- **CORS**: `ALLOWED_ORIGIN` (`*` ili popis), uvijek dopušteni `topple://app` i `https://appassets.androidplatform.net` (`APP_ORIGINS`) te domene portala (`PORTAL_ORIGIN`: crazygames, itch, hwcdn).
- **Ograničenje zahtjeva**: `limited(req, bucket, max, windowMs)` u memoriji po IP-u (prva vrijednost `X-Forwarded-For` ili adresa socketa); sve se briše svaki sat.

---

## 3. Podatkovni model

SQLite baza (`DB_PATH`, zadano `server/topple.db`), `PRAGMA journal_mode = WAL`. Migracije su u `server.js` redom po `PRAGMA user_version`; svaka je idempotentna (provjerava postoji li stupac).

### Tablice

| Tablica | Ključ | Važni stupci | Shema |
|---|---|---|---|
| `users` | `id` | `name` (UNIQUE NOCASE), `token_hash` (stari, NOT NULL), `endless_next`, `endless_stars`, `created_at`; v1: `email`, `password_hash`, `google_sub`; v2: `skin`; v4: `last_seen`; v9: `apple_sub`; v10: `apple_refresh`; v12: `plus`, `plus_tx`; v13: `platform` | v0 + |
| `campaign` | (`user_id`, `level`) | `stars`, `moves`, `updated_at` — najbolji rezultat po razini | v0 |
| `daily` | (`user_id`, `date`) | `moves`, `time_ms`, `stars`, `updated_at`; indeks `daily_rank (date, moves, time_ms)` | v0 |
| `endless` | (`user_id`, `n`) | `stars`, `moves`, `updated_at` | v0 |
| `sessions` | `token_hash` | `user_id`, `created_at` | v1 |
| `guests` | `id` (nasumični ID preglednika) | `name`, `lang`, `first_seen`, `last_seen`, `visits`, `levels`, `stars`, `endless`, `daily`, `user_id`; v13: `platform`; indeks `guests_seen` | v3 |
| `admins` | `name` (NOCASE) | `password_hash` | v4 |
| `admin_sessions` | `token_hash` | `admin`, `created_at` | v4 |
| `password_resets` | `token_hash` | `user_id`, `created_at` (vrijedi 1 h) | v5 |
| `plays` | (`pid`, `level`) | `pid` = `u<id>` ili `g<guestId>`; `first_seen`, `attempts`, `solved_at`, `time_ms`, `moves`, `hints` | v6 |
| `friends` | (`user_id`, `friend_id`) | `created_at`; indeks `friends_of` | v7 |
| `push_subs` | `endpoint` | `p256dh`, `auth`, `user_id`, `guest`, `lang`, `last_solved`, `streak`, `last_sent`, `created_at` | v8 |
| `ad_events` | — | `t`, `kind` (`shop`, `viewed`, `dismissed`, `none`, `sim`), `pid`; v13: `platform`; indeks `ad_events_t` | v11 |
| `journeys` | `gid` (ID gosta) | `first_seen`, `first_day` (igračev lokalni datum prvog posjeta), `platform`, `src` (`utm_source`), `campaign` (`utm_campaign`), `ref` (samo domena), `bot`; indeks `journeys_seen` | v14 |
| `journey_steps` | (`gid`, `step`) | `step` (`open`, `move`, `solve1`, `solve3`, `daily`, `return`; `signup` upisuje server pri novom računu), `t`, `day` (lokalni datum koraka) | v14 |

Jedinstveni djelomični indeksi: `users_email` (v1, `email` NOCASE), `users_google` (v1), `users_apple` (v9).

### Povijest migracija

| `user_version` | Promjena |
|---|---|
| 1 | načini prijave (`email`, `password_hash`, `google_sub`), tablica `sessions`; stari `users.token_hash` postaje prva sesija |
| 2 | `users.skin` |
| 3 | `guests` |
| 4 | `users.last_seen` (popunjen iz rezultata), `admins`, `admin_sessions` |
| 5 | `password_resets` |
| 6 | `plays` |
| 7 | `friends` |
| 8 | `push_subs` |
| 9 | `users.apple_sub` |
| 10 | `users.apple_refresh` |
| 11 | `ad_events` |
| 12 | `users.plus`, `users.plus_tx` |
| 13 | `platform` u `users`, `guests`, `ad_events` |

### Datoteke uz bazu (ne u gitu, `.gitignore`: `server/*.json`, `server/*.db*`)

| Datoteka | Piše je | Čita je |
|---|---|---|
| `vapid.json` | `push.js` (sam, pri prvom pokretanju) | `push.js` |
| `smtp.json` | `admin.js set-smtp` | `mail.js` |
| `apple.json` | `admin.js set-apple` | `apple.js` |
| `play.json` | `admin.js set-play` | `play.js` |
| `gdrive.json` | `gdrive-auth.js` | `gdrive.js` |
| `backup-<dan>.db`, `backup.log` | `backup.js` | — |

### Lokalno stanje u pregledniku

`localStorage` s prefiksom `topple-` (objekt `store` u `igra.html`): napredak, savjeti (`hints`), korisnik, izgled, ID gosta (`gid`), Plus. Na iOS-u se kopija čuva i u aplikaciji (poruka `store`). Stare adrese prenose napredak u `#import=` (`mergeImport`).

---

## 4. Moduli

### 4.1 Pravila igre (`web/core.js`)

| Pojam | Implementacija |
|---|---|
| Mreža | `W = 6`, `H = 8`, red 0 na vrhu; blok `{x, y, w, t, d?, g?}` |
| Tipovi | `r` crveni, `n` obični, `i` led, `f` kamen, `h` teški, `k` krhki, `b` balon, `a` strelica (`d` = 1 / -1), `s` opruga |
| Potezi (`moves`) | blok klizi za 1…max slobodnih polja; led samo do kraja; strelica samo u smjeru `d`; `f`, `s` i razbijeni (`g`) se ne miču |
| Opruga (`slide`) | blok koji se zaustavi uz oprugu odbije se i klizi do kraja na suprotnu stranu (jednom) |
| Gravitacija (`settle`) | u krugu: sve što pada spusti se za red (odozdo), zatim baloni dignu za red (odozgo), dok se išta miče; teški blok koji je pao bar jedan red razbije `k` ispod sebe (`g: true`) i pada dalje |
| Pobjeda (`won`) | crveni u redu `exit` i dodiruje desni rub |
| Solver | `solve` (BFS, broj poteza, limit stanja; `-1` nerješivo, `-2` preko limita), `solvePath` (najkraći niz poteza za savjete) |
| Zvjezdice | `starsFor`: 3 za `opt`, 2 za `opt + 2`, inače 1 (server i igra) |

### 4.2 Generator, dnevna i beskonačna zagonetka (`web/gen.js`)

- PRNG mulberry32 (`rng`), seed iz FNV-1a (`hashSeed`). `make(spec, ri)` nasumično slaže blokove; nasumični brojevi za nove tipove troše se samo kad ih spec traži.
- `search` pokušava ploče dok solver ne da `opt…max`; za `heavy`, `balloon`, `arrow`, `spring` provjerava da je mehanika potrebna (`needs`).
- `GAME = { maxStates: 25000, maxTries: 20000 }` za generiranje na uređaju; `seeded` proširuje `max` do 3 puta s novim seedom.
- **Beskonačno**: `endlessSpec(n)` (težina raste svakih 5 zagonetki), strelice i opruge od `NEW_BLOCKS_ENDLESS = 31`; seed `endless:<n>`.
- **Dnevna**: `dailySpec(date)` po danu u tjednu (nedjelja teža), strelice i opruge od `NEW_BLOCKS_DAILY = '2026-11-04'`; seed `daily:<date>`; datum po `Europe/Zagreb` (`today`).
- `web/puzzles.js`: unaprijed generirano 300 beskonačnih i 366 dnevnih (2026-11-01 do 2027-11-01), `npm run puzzles` (`tools/generate-puzzles.js`, sve jezgre, cache u `tools/.cache/`). Iza kraja datoteke igra (u `gen-worker.js`) i server generiraju istu ploču.
- Server prima dnevni rezultat samo za danas ili jučer (`validDate`); beskonačni samo do `endless_next`.

### 4.3 Razine (`tools/generate-levels.js` → `web/levels.js`)

- 120 razina u 12 poglavlja (`CHAPTERS` u `i18n.js`); niz `SPECS` određuje cilj (`opt`, `max`) i sastav.
- Razine 1–10 dijele stari LCG (zadržan radi istih ploča); od 11. svaka ima svoj seed (`BASE + i * 7919`, mulberry32), pa se mogu tražiti paralelno (`--only`).
- Cache i nastavak: `tools/.cache/level-*.json`, napredak `.progress` svakih 25 pokušaja; `--upto N` zapisuje samo razine 1–N.
- Nakon generiranja primjenjuju se zamjene po podacima igranja: `SWAPS = [[5, 6], [9, 21], [10, 24]]`.
- `npm run verify` (`tools/verify-levels.js`) ponovno rješava sve razine i sve zagonetke iz `puzzles.js` i provjerava stabilnost ploče i točan `opt`.

### 4.4 Savjeti (`useHint` u `igra.html`)

- Sljedeći potez najkraćeg rješenja (`solvePath`) iz trenutnog stanja, računa se u `gen-worker.js` (`kind: 'hint'`); plan se priprema unaprijed (`makePlan`).
- Zaliha: `HINT_START = 3`, `+HINT_DAILY = 1` dnevno do `HINT_MAX = 10` (`refreshHints`), lokalno u `store('hints')`. S Topple Plusom bez ograničenja.
- U dnevnoj zagonetki savjeta nema (`hint.dailyOff`). Ponovni prikaz istog savjeta je besplatan.
- Upotrijebljeni savjeti broje se u `plays.hints` (samo razine).
- Tekstualni savjeti za pojedine razine: `HINT_KEYS` (ključevi `hint.<N>` u `i18n.js`).

### 4.5 Reklame za savjete

| Okruženje | Izvor | Kod |
|---|---|---|
| Web | Google H5 Games Ads (`adsbygoogle.js`, `adBreak`), `TOPPLE_ADS.client/test/simulate`; bez klijenta probni prozor | `igra.html` |
| iOS | AdMob reklama s nagradom; UMP pa ATT | `ios/Topple/Ads.swift`, ID-jevi u `project.yml` |
| Android | AdMob reklama s nagradom; UMP | `Ads.kt`, ID-jevi u `android/gradle.properties` |
| CrazyGames | `sdk.ad.requestAd('rewarded')` | `igra.html` (`CG`) |
| itch.io | nema | — |

Događaji se šalju na `POST /api/ad` (`kind` iz `AD_KINDS`) i broje u `/admin`.

### 4.6 Topple Plus

- Jednokratna kupnja `software.rdd.topple.plus` (`PLUS_PRODUCT`): neograničeni savjeti.
- iOS: StoreKit 2 (`Store.swift`); aplikacija šalje potpisanu transakciju (`jws`) na `/api/plus`; `plus.js` provjerava lanac `x5c` do Apple Root CA G3 (pin SHA-256), OID oznake i potpis, bez mreže.
- Android: Play Billing (`Store.kt`); token kupnje (`play.token`) provjerava `play.js` preko Google Play Developer API-ja; `plus_tx` = `gp:<orderId>`.
- Povrat (`revocationDate` / `canceled`) briše oznaku; ista kupnja na najviše `PLUS_SHARE = 6` drugih računa.
- Oznaka PLUS (`plus`) vidi se na ljestvicama, kod prijatelja i u profilu.

### 4.7 Ljestvice (`board()`)

| `mode` | Poredak | Napomena |
|---|---|---|
| `daily` | `moves`, pa `time_ms` | po `date` (zadano danas) |
| `endless` | `endless_next` DESC, `endless_stars` DESC | |
| `campaign` | zbroj zvjezdica DESC, broj razina DESC, zbroj poteza | |

Prvih 50 redova i red igrača (`mine`). S `?friends=1` samo igrač i njegovi prijatelji, rang izračunat među njima.

### 4.8 Prijatelji

Jednosmjerno praćenje po korisničkom imenu (`friends`), najviše `MAX_FRIENDS = 100`. `GET /api/friends` vraća imena i popis onih s Plusom; `POST {add}` / `{remove}`.

### 4.9 Podsjetnik za dnevnu zagonetku

- Web: Web Push (`push.js`, RFC 8291 `aes128gcm`, VAPID ES256); pretplata `/api/push/subscribe`, odjava `/unsubscribe`, `/solved` javlja riješeno i niz; prikaz u `sw.js`.
- `sendReminders()` svakih 10 minuta (prvi put minutu nakon starta): od `REMIND_HOUR` (po `TZ_GAME`) jednom dnevno onima koji danas nisu riješili; tekst na 4 jezika (`REMIND`), s nizom ako je jučer riješeno; 404/410 briše pretplatu.
- Dopušteni push servisi: `validEndpoint` (HTTPS, domene `googleapis.com`, `push.services.mozilla.com`, `push.apple.com`, `notify.windows.com`).
- iOS i Android: lokalna obavijest u aplikaciji (poruka `remind`), bez servera.

### 4.10 Zaboravljena lozinka

`/api/forgot` (isti odgovor postoji li račun ili ne; najviše 3 poveznice po računu na sat; 5 zahtjeva po IP-u na sat) šalje e-mail (`RESET_MAIL`, 4 jezika) s poveznicom `PUBLIC_URL/igra.html#reset=<token>`. `/api/reset` postavlja lozinku, briše sve poveznice i sve sesije računa i vraća novu sesiju. Bez SMTP postavki vraća 503 `reset_off`.

### 4.11 Brisanje računa

`POST /api/account/delete` traži lozinku ili, za račune bez lozinke, upisano korisničko ime. `deleteUser()` (koristi ga i `admin.js delete`): poništava Apple prijavu (`apple.js revoke`, ako postoji `apple_refresh`), briše `campaign`, `daily`, `endless`, `sessions`, `password_resets`, `push_subs`, `friends` (u oba smjera), `plays` (`u<id>`), anonimizira `ad_events.pid`, odvezuje `guests.user_id` i briše `users` — u transakciji.

### 4.12 Gosti i statistika igranja

- `POST /api/guest`: ID (`GUEST_ID` regex), ime gosta, jezik, napredak (uzima se maksimum); nova posjeta nakon 30 minuta odsutnosti.
- `POST /api/funnel`: put novog igrača (`gid`, `step`, `day`; uz `open` i `src`, `campaign`, `ref`, `bot`). Svaki korak jednom po gostu (`INSERT OR IGNORE`), koraci osim `open` traže postojeći put (409), `return` mora biti kasniji dan od prvog. Bot = `navigator.webdriver` ili poznati user agent (`isBotUA`); IP i user agent se ne spremaju. Igra šalje samo igraču bez ikakvog napretka; izvor prvog posjeta pamti `topple-src` (početna stranica ili igra).
- `POST /api/play`: `kind` `start` (pokušaji do prvog rješenja) ili `solve` (vrijeme, potezi, savjeti; samo prvo rješenje), za `u<id>` ili `g<guestId>`.
- Ograničenja za goste (`GUEST`) provode se samo u igri; server ne prima rezultate bez tokena.

### 4.13 Prepoznavanje platforme (`platformOf`)

Iz zaglavlja `Origin` ili `Referer`: `topple://` → `ios`; `appassets.androidplatform.net` → `android`; itch/hwcdn → `itch`; `crazygames.` → `crazygames`; `topple.rdd.software`, `github.io`, `localhost`, `127.0.0.1` → `web`; inače `null`. Sprema se u `users.platform`, `guests.platform`, `ad_events.platform`.

### 4.14 Administracija (`adminStats`)

`GET /api/admin/stats[?since=<ms>]` vraća: igrače i goste online (15 min), ukupne brojke, prozore 1/7/30 dana, aktivnost zadnjih 14 dana, uspjeh po razini (`levels`), težinu po razini iz `plays` (`difficulty`: pokušaji, medijan vremena, savjeti, višak poteza, udio savršenih), goste po broju razina, reklame po vrsti i platformi, igrače po platformi, načine prijave, izglede, jezike gostiju, top 20, nove i sve igrače (`allUsers`) i „ukupno igralo” (`everyone`). Stranica `/admin` iz toga crta tablice i grafove i nudi „Kopiraj podatke” (JSON).

### 4.15 API rute

Svi odgovori su JSON s `Cache-Control: no-store`; greške imaju `error` (hrvatski) i `code` koji igra prevodi (`srv.<code>`). „Token” = `Authorization: Bearer` sesije igrača.

| Metoda | Ruta | Autentikacija | Svrha | Rate limit |
|---|---|---|---|---|
| GET | `/api/health` | — | provjera rada, današnji datum | — |
| GET | `/api/config` | — | javne postavke: `googleClientId`, `googleIos`, `passwordReset`, `pushKey`, `remindHour`, `appleWeb` | — |
| GET | `/api/stats` | — | igrači (računi), `played` (računi + gosti bez računa koji su riješili barem jednu zagonetku; na početnoj stranici), gosti, aktivni, online, riješeno | — |
| POST | `/api/guest` | — | napredak gosta | 60/min |
| POST | `/api/funnel` | — | korak puta novog igrača | 60/min |
| POST | `/api/play` | token ili `guest` | početak/rješenje razine | 120/min |
| POST | `/api/ad` | token ili `guest` (neobavezno) | događaj reklame | 60/min |
| POST | `/api/register` | — | novi račun (`name`, `password`, `email?`, `guest?`) | 10/h |
| POST | `/api/login` | — | prijava imenom ili e-mailom | 20/15 min |
| POST | `/api/google` | — (s tokenom povezuje) | prijava/registracija Googleom (`credential`) | 20/15 min |
| POST | `/api/apple` | — (s tokenom povezuje) | Apple prijava (`identityToken`, `code`, `name`) ili `verifier` | 20/15 min |
| POST | `/api/apple/callback` | — (form_post od Applea) | Apple web prijava za Android, 303 na `software.rdd.topple://apple` | 20/15 min |
| POST | `/api/logout` | token | briše ovu sesiju | — |
| POST | `/api/forgot` | — | e-mail za novu lozinku | 5/h |
| POST | `/api/reset` | jednokratni token iz poveznice | nova lozinka, odjava svih uređaja | 20/15 min |
| GET | `/api/me` | token | profil, napredak, statistika, mjesta na ljestvicama | — |
| POST | `/api/account` | token | `name`, `email`, `password` (+`currentPassword`), `skin` | 30/15 min |
| POST | `/api/account/delete` | token | brisanje računa | 30/15 min |
| POST | `/api/plus` | token | potvrda Topple Plusa (`jws` ili `play.token`) | 30/15 min |
| POST | `/api/score` | token | rezultat (`mode`, `level`/`date`/`n`, `moves`, `timeMs`), provjera `replay` | 120/min |
| GET | `/api/leaderboard` | neobavezno (`friends=1` traži token) | `mode=daily|endless|campaign`, `date`, `friends` | — |
| GET, POST | `/api/friends` | token | popis; `{add}` / `{remove}` | POST 60/15 min |
| POST | `/api/push/subscribe` | neobavezno (`guest`) | pretplata na podsjetnik | 30/15 min (sve `/api/push/*`) |
| POST | `/api/push/unsubscribe` | — | odjava | |
| POST | `/api/push/solved` | — | dnevna riješena, niz | |
| POST | `/api/admin/login` | — | prijava administratora (`user`, `password`) | 10/15 min |
| POST | `/api/admin/logout` | admin token | odjava | — |
| GET | `/api/admin/stats` | admin token | statistika za `/admin` | — |
| OPTIONS | bilo koja | — | CORS preflight (204) | — |

Format poteza: `moves = [[indeksBloka, pomak], …]`, 1–500 poteza; crveni mora stići do izlaza točno na zadnjem potezu.

---

## 5. Pozadinski poslovi i integracije

| Posao / integracija | Gdje | Kako |
|---|---|---|
| Ažuriranje servera | zakazani zadatak „Topple update” (svake 2 min) → `server/update.ps1` | `git fetch origin main`; ako ima novog: `git reset --hard origin/main`, `Restart-Service topple`, provjera `/api/health`; zapis `update.log` |
| Sigurnosna kopija | zakazani zadatak „Topple backup” (dnevno 04:30) → `server/backup.js` | `VACUUM INTO backup-<pon…ned>.db` (7 lokalnih), zatim Google Drive |
| Google Drive | `server/gdrive.js`, jednokratno `server/gdrive-auth.js` | OAuth (Desktop klijent, scope `drive.file`, lokalni redirect na portu 53682), refresh token u `gdrive.json`; mapa `RDD/DB_Backups/Topple`, čuva zadnjih 30 (`keep`) |
| Podsjetnici | `setInterval` u `server.js` (10 min) | `sendReminders()` → `push.js sendPush` |
| SMTP | `server/mail.js` | vlastiti SMTP klijent (465 = TLS, ostalo STARTTLS); postavke iz okoline ili `smtp.json` |
| Google prijava | `server.js` (`verifyGoogle`) | JWKS `https://www.googleapis.com/oauth2/v3/certs`, cache po `max-age` |
| Apple prijava | `server.js` (`verifyApple`), `server/apple.js` | JWKS `https://appleid.apple.com/auth/keys`; `/auth/token` i `/auth/revoke` s ES256 client secretom iz `apple.json` |
| Apple kupnja | `server/plus.js` | provjera JWS-a bez mreže |
| Google Play kupnja | `server/play.js` | servisni račun (`play.json`) → OAuth JWT → `androidpublisher/v3/.../purchases/products/.../tokens/...` |
| Game Center / Play Games | `Native.swift` (`GameCenter`), `GamesServices.kt` | iz poruke `gc`; Play Games ID-jevi u `res/values/games-ids.xml` (prazni = isključeno) |
| Nova verzija aplikacije | `ios/Topple/Updates.swift`, `android/.../Updates.kt` | iOS: iTunes lookup po bundle ID-ju; Android: Play In-App Updates (flexible) |
| Stanje u trgovinama | `.github/workflows/store-status.yml` (cron `20 4 * * *` UTC) → `.github/scripts/store-status.js` | samo čitanje App Store Connecta i Google Playa; `store-status.json` force-push na granu `store-status` |

---

## 6. Konfiguracija

### Varijable okoline API-ja (`server/`)

| Varijabla | Zadano | Značenje |
|---|---|---|
| `PORT` | `8787` | port API-ja |
| `HOST` | `127.0.0.1` | adresa slušanja |
| `DB_PATH` | `server/topple.db` | baza; određuje i mapu za `*.json` postavke |
| `ALLOWED_ORIGIN` | `*` | CORS popis, odvojeno zarezom |
| `TZ_GAME` | `Europe/Zagreb` | zona za dnevnu zagonetku i podsjetnik |
| `REMIND_HOUR` | `17` | sat podsjetnika |
| `PUBLIC_URL` | `https://topple.rdd.software` | adresa u e-mailu za lozinku |
| `GOOGLE_CLIENT_ID` | prazno | web Google client ID; prazno = bez Google prijave |
| `GOOGLE_IOS_CLIENT_ID` | prazno | iOS Google client ID(-jevi), zarezom |
| `APPLE_BUNDLE_ID` | `software.rdd.topple` | publika Apple tokena (iOS) |
| `APPLE_SERVICE_ID` | prazno | Services ID za Apple web prijavu (Android) |
| `ANDROID_PACKAGE` | `software.rdd.topple` | paket za provjeru Play kupnje |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_TLS` | prazno | SMTP umjesto `smtp.json` (okolina ima prednost) |
| `PLUS_ROOT_SHA256` | Apple Root CA G3 | zamjena pina korijenskog certifikata (testovi) |
| `APPLE_AUTH_URL`, `PLAY_OAUTH_URL`, `PLAY_API_URL`, `GDRIVE_OAUTH_URL`, `GDRIVE_API_URL`, `PUSH_TEST_PREFIX` | stvarne adrese | preusmjeravanje na lažne servise u testovima |

Na serveru varijable postavlja `install.ps1` kroz `nssm set topple AppEnvironmentExtra` (`PORT`, `DB_PATH`, `ALLOWED_ORIGIN` te, ako su zadani, `GOOGLE_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID`, `APPLE_SERVICE_ID`).

### Datoteke s postavkama

| Datoteka | Sadrži (bez vrijednosti) |
|---|---|
| `web/config.js` | `TOPPLE_API`, `TOPPLE_PORTAL`, `TOPPLE_ADS`, `TOPPLE_IOS_APP_ID`, `TOPPLE_PLAY_LIVE`, `TOPPLE_ANDROID_TEST` |
| `web/web.config` | IIS: HTTPS preusmjeravanje, `/api/*` → `127.0.0.1:8787`, zadani dokument, bez cachea |
| `web/ads.txt`, `web/app-ads.txt` | izdavač za AdSense/AdMob |
| `ios/project.yml` | `MARKETING_VERSION`, `CURRENT_PROJECT_VERSION`, `GOOGLE_IOS_CLIENT_ID`, `ADMOB_APP_ID`, `ADMOB_REWARDED_ID` (Debug koristi Googleovu probnu jedinicu) |
| `ios/Topple.storekit` | lokalno testiranje kupnje u Xcodeu |
| `android/gradle.properties` | `admobAppId`, `admobRewardedId` |
| `android/keystore.properties` (nije u gitu) | lokalno potpisivanje: `storeFile`, `storePassword`, `keyAlias`, `keyPassword` |
| `android/app/src/main/res/values/games-ids.xml` | Play Games ID-jevi |
| `android/app/debug.keystore` | fiksni debug ključ (standardne lozinke, nije tajna) |
| uz bazu na serveru | `vapid.json`, `smtp.json`, `apple.json`, `play.json`, `gdrive.json` (vidi 3.) |

### Tajne u GitHub Actionsu (samo nazivi)

| Tajna | Koristi |
|---|---|
| `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` | `ios.yml` (release), `store-status.yml` |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | `android.yml` (potpisani `.aab`) |
| `PLAY_SERVICE_ACCOUNT_JSON` | `android.yml` (upload), `play-listing.yml`, `store-status.yml` |

---

## 7. Build i deploy

### Web

| Kanal | Kako |
|---|---|
| Vlastiti server `https://topple.rdd.software` | IIS poslužuje `C:\inetpub\wwwroot\topple\web` (git checkout); `update.ps1` svake 2 minute instalira novi `main`. Postava jednom: `server/install.ps1` (provjera programa, ARR proxy, klon, mapa podataka `C:\inetpub\topple-data`, NSSM servis `topple`, IIS stranica, zakazani zadaci). HTTPS: win-acme (`server/README.md`). Skripte su UTF-8 s BOM-om i CRLF. |
| GitHub Pages (rezervna kopija bez ljestvice) | `pages.yml` na push u `main`: `test-core`, `test-content`, `test-server`, `test-gdrive`, `verify-levels`, zatim objava mape `web/`. |
| Lokalno | `npm run serve` (http-server na 8080) ili izravno otvoriti `web/index.html` / `web/igra.html`. API: `npm run api`. |

### iOS (`.github/workflows/ios.yml`)

- Push na `main` ili `claude/**` s promjenom u `ios/`: build za simulator bez potpisa (`xcodegen`, `xcodebuild … CODE_SIGNING_ALLOWED=NO`).
- Ručno, ulaz `release` (boolean): privremeni distribucijski certifikat i profil (`ios/tools/ci-signing.js create`), ručno potpisivanje, archive s `CURRENT_PROJECT_VERSION = run_number + 100`, export i `altool --upload-app`, tekstovi i odabir builda (`ios/tools/appstore-upload.js --whats-new --version --build`), na kraju brisanje certifikata. Tajne: `ASC_*`.
- Lokalno: `ios/tools/release.sh` ili Xcode Archive. Web dio se kopira u bundle pri svakom buildu (`../web` kao resources).

### Android (`.github/workflows/android.yml`)

- Push na `main` ili `claude/**` s promjenom u `android/` ili `web/`, ili ručno.
- Uvijek debug APK (artefakt `topple-debug-apk`); s tajnama ključa potpisani `.aab` (`topple-release-aab`); `versionCode` = `GITHUB_RUN_NUMBER + 100`.
- Ručni ulazi: `upload` (`none` / `alpha` / `internal`) i `notes`; s `PLAY_SERVICE_ACCOUNT_JSON` upload i slanje na pregled (`android/tools/play-upload.js`).
- `play-listing.yml` (ručno, ulaz `images`): tekstovi iz `android/PlayStore.md` i grafike iz `android/store/` (`android/tools/playstore-upload.js`).
- `web/` se pakira kao assets bez `admin`, `web.config`, `ads.txt`, `app-ads.txt` (`ignoreAssetsPattern`).

### Portali (`.github/workflows/portals.yml`)

Na push u `main` (promjena u `web/` ili packageru) ili ručno: `node tools/package-portal.js crazygames` i `itch` → artefakt `topple-portals` (`dist/topple-crazygames.zip`, `dist/topple-itch.zip`). Paket: `igra.html` kao `index.html` bez manifesta, potrebne datoteke, `TOPPLE_PORTAL` u `config.js`; bez service workera. Upload na portal je ručan (`docs/PORTALS.md`).

### Ostali alati

| Naredba | Što radi |
|---|---|
| `npm run generate` | generira razine i provjerava ih |
| `npm run puzzles` | generira `web/puzzles.js` |
| `npm run video` | promo videi (`tools/make-video.js`, izlaz `dist/videos/`) |

---

## 8. Testovi

| Naredba | Datoteke | Što pokriva |
|---|---|---|
| `npm test` | `tools/test-core.js`, `tools/test-content.js` | 23 testa pravila iz `core.js` (gravitacija, led, kamen, baloni, teški/krhki, strelice, opruge, solver); potpunost `content.js`/`i18n.js` na 4 jezika, stilovi u `theme.css`, ključevi `data-i18n` i `t('…')` u HTML-u, parsiranje inline skripti (`index.html`, `igra.html`, `admin/index.html`) |
| `node tools/find-board.js 7 --minutes 5` | `tools/find-board.js` | Traži zamjensku ploču za razinu: isti cilj i vrste blokova, prolazi uvjete iz `tools/level-quality.js` (posebni blokovi mijenjaju rješenje, najviše jedan kobni prvi potez, „zaglavi u 3 poteza” do 40 %); generator ih primjenjuje od razine 121 (`QUALITY_FROM`) |
| `node tools/find-board.js 117 --near --needs s` | `tools/find-board.js` | Za velike ciljeve (8+): polazi od postojeće ploče i mijenja je malim pomacima (pomak, širina, dodani ili maknuti blok, smjer strelice) dok cilj ostaje isti, a traženi blok postane nužan. |
| `node tools/find-board.js 24 --steer --needs i --max-losing 2` | `tools/find-board.js` | Kad blizu stare ploče nema ploče s istim ciljem: cilj smije odlutati, traženje drži posebne blokove nužnima i vraća cilj (vraća se na najbolju ploču svakih 150 koraka). `--from ploča.json` kreće od druge ploče; vrste blokova koje joj nedostaju dodaje pretvaranjem običnih blokova. |
| `node tools/level-metrics.js 5 6 7` | `tools/level-metrics.js` | Težina razine iz cijelog prostora stanja: broj stanja, udio stanja iz kojih se više ne može pobijediti, dobri i kobni prvi potezi, broj najkraćih rješenja, šansa nasumičnog igrača; za odabir zamjenskih ploča (`REPLACE` u generatoru, stara ploča u `RETIRED` u `server.js`) |
| `npm run test:browser` | `tools/test-browser.js` | Playwright (Chromium) na lokalnoj kopiji `web/`: novi igrač (375 px i računalo, potez povlačenjem bez klika, pomoć nestaje i vraća se nakon zastoja), igrač s napretkom, prijavljeni igrač na novom uređaju, pokvaren localStorage, ponuda dnevne nakon 3. razine, `/api/funnel` uz lažni API i kad API ne radi; nije dio `npm test` |
| `npm run test:server` | `tools/test-server.js`, `tools/test-gdrive.js` | API end-to-end na privremenoj bazi (registracija, prijave, Google/Apple s lokalnim ključevima, rezultati i `replay`, ljestvice, prijatelji, push, reset lozinke, Plus, brisanje…); `gdrive.js` protiv lažnog Drivea |
| `npm run verify` | `tools/verify-levels.js` | sve razine i sve zagonetke u `puzzles.js`: stabilna početna ploča i točan `opt` |

U CI-ju (`pages.yml`) skripte se pokreću izravno, ne preko `npm test`.

`tools/test-units.js` (dio `npm test`, i u CI-ju u `pages.yml`) ima 57 jediničnih testova: rubni slučajevi pravila iz `core.js` i minimalnost `solvePath`, determinizam `gen.js` i granice novih blokova (#31, 2026-11-04), usklađenost prijevoda (`{placeholder}`, poglavlja, množina, odabir jezika), te pomoćne funkcije servera (`validEndpoint`, `replay`, lozinke, Apple JWT, `play.config`), bez mreže i s privremenom bazom.

---

## 9. Poznata ograničenja i nalazi

Nalazi su samo zabilježeni, ništa nije mijenjano.

| # | Što | Gdje | Zašto je važno | Prijedlog |
|---|---|---|---|---|
| 1 | Server se ažurira bez testova: `update.ps1` instalira svaki novi `main`, a testovi se izvode samo u `pages.yml`, neovisno o tome. | `server/update.ps1`, `.github/workflows/pages.yml` | Commit koji ruši testove svejedno dođe na produkcijski API unutar 2 minute. | Zaštita grane `main` sa obaveznim statusom testova, ili da `update.ps1` prati granu/tag koji CI postavi tek nakon uspješnih testova. |
| 2 | CI ne zove `npm test`, nego navodi skripte pojedinačno. | `.github/workflows/pages.yml` | Svaka nova test skripta mora se ručno dodati i u workflow (`test-units.js` je dodan). | U `pages.yml` koristiti `npm test`, `npm run test:server`, `npm run verify`. |
| 3 | Ograničenje zahtjeva uzima prvu vrijednost `X-Forwarded-For`, koju klijent može sam poslati; bez zaglavlja iza IIS-a svi dijele adresu `127.0.0.1`. | `limited()` u `server/server.js` | Ograničenja za prijavu, registraciju i `/api/forgot` mogu se zaobići promjenom zaglavlja, ili se svi klijenti dijele u istom spremniku. | Uzeti zadnju vrijednost koju dodaje ARR (ili zaglavlje koje postavlja samo IIS) i dokumentirati postavku ARR-a. |
| 4 | Ponovno pokretanje `install.ps1` prepisuje `AppEnvironmentExtra` i čuva samo tri ID-ja prijave. | `server/install.ps1` | Ručno postavljene varijable (`REMIND_HOUR`, `SMTP_*`, `PUBLIC_URL`, `APPLE_BUNDLE_ID`, `TZ_GAME`) nestaju bez upozorenja. | Sačuvati sve postojeće varijable ili ih ispisati prije prepisivanja. |
| 5 | `CLAUDE.md` u „Sljedeći koraci” navodi razine 61–120 kao posao koji tek treba napraviti. | `CLAUDE.md` | `web/levels.js` već ima 120 razina u 12 poglavlja; zastarjela uputa. | Ažurirati odjeljak. |
| 6 | `docs/DESIGN.md` opisuje staro stanje: „20 ručno odabranih razina”, „trenutno 60 razina”, „jedan račun po uređaju: nadimak”, tablica blokova bez strelice i opruge, plan prema SpriteKitu. | `docs/DESIGN.md` | Novi čitatelj dobiva krivu sliku igre i računa. | Ažurirati ili jasno označiti kao povijesni dokument. |
| 7 | Tablica API-ja u `server/README.md` je nepotpuna, a `/api/config` je opisan samo kao „Google Client ID”. | `server/README.md` | Nedostaju `/api/guest`, `/api/play`, `/api/ad`, `/api/push/*`, `/api/friends`, `/api/plus`, `/api/account/delete`, `/api/apple/callback`, `/api/admin/logout`; tablica varijabli nema `ANDROID_PACKAGE`, `SMTP_TLS`. | Dopuniti (ili uputiti na odjeljak 4.15 ovog dokumenta). |
| 8 | Zastarjeli komentari u kodu: `server.js` kaže „nginx in front of it” (ispred je IIS); popis `Env:` na vrhu `server.js` nema `REMIND_HOUR`, `GOOGLE_IOS_CLIENT_ID`, `APPLE_BUNDLE_ID`, `ANDROID_PACKAGE`; `config.js` kaže da u aplikaciji savjeti dolaze „only from the daily refill” (postoji AdMob). | `server/server.js`, `web/config.js` | Zbunjuje pri održavanju. | Ispraviti komentare. |
| 9 | `android/README.md` kaže „Na iOS-u reklama nema”; `ios/README.md` u „Kako je složeno” navodi samo poruke `haptic`, `share`, `remind`, `gc`. | `android/README.md`, `ios/README.md` | iOS ima AdMob (`Ads.swift`) i poruke `plus`, `signin`, `ad`, `review`, `update`, `store`. | Ažurirati README-je. |
| 10 | Service worker ne sprema `vodic.html` i `o-igri.html`, a na njih vode poveznice iz izbornika igre i početne stranice. | `web/sw.js` (`FILES`) | Bez interneta poveznica „Vodič i strategija” ne radi (navigacija pada na `igra.html`). | Dodati ih u `FILES` (pravilo iz `CLAUDE.md`). |
| 11 | iOS aplikacija pakira cijelu mapu `web/`, uključujući `admin/`, `web.config`, `ads.txt`; Android ih izostavlja. | `ios/project.yml` (`../web` kao resources) | Interni alat završava u javnoj aplikaciji; nepotrebne datoteke u bundleu. | Isključiti te datoteke u `project.yml` (npr. `excludes`). |
| 12 | Ispravljeno 2026-12-09: `admin.js list` sad prikazuje i Apple prijavu (prije nije čitao `apple_sub`). | `server/admin.js` | Računi prijavljeni Appleom prikazuju se kao „samo uređaj”. | Dodati `apple_sub` u upit i ispis (kao `method()` u `adminStats`). |
| 13 | Kad `play.json` nije postavljen, `/api/plus` za Android vraća 400 `plus_invalid` kao da je kupnja neispravna. | `server/server.js` (`r.off`), `server/play.js` | Greška postave izgleda kao odbijena kupnja; teško za dijagnozu. | Za `off` vratiti 503 s posebnim `code` i zapisati u log. |
| 14 | Provjera u `test-content.js` nikad ne pada: `assert.ok(… >= … \|\| true)`. | `tools/test-content.js` (`CHAPTERS`) | Lažni osjećaj pokrivenosti za nazive poglavlja. | Ukloniti `\|\| true` ili obrisati provjeru. |
| 15 | `SWAPS` u generatoru mijenja koja ploča stoji pod kojim brojem razine, a server sprema rezultate po broju (`campaign.level`, `plays.level`; otključavanje izgleda po broju razine). | `tools/generate-levels.js`, `server/server.js` | Nakon zamjene stari rezultati i statistika težine odnose se na drugu ploču. | Pri zamjeni zabilježiti datum (već postoji `since` u `/admin`) i razmotriti stabilni ID razine. |
| 16 | `validEndpoint` dopušta bilo koju poddomenu `googleapis.com`, ne samo push servis. | `server/push.js` (`PUSH_HOSTS`) | Server se može natjerati na POST prema drugim Googleovim API-jima (ograničen rizik, sadržaj je šifriran). | Suziti na `fcm.googleapis.com` (README već navodi tu domenu). |
| 17 | Komentar u `gen.js` kaže da `generate-levels.js` ovisi o redoslijedu nasumičnih brojeva „to reproduce levels 1-20”; stvarno ovise sve razine (1–10 dijele LCG tok, od 11. svaka svoj seed). | `web/gen.js` (`make`) | Može navesti na zaključak da je promjena redoslijeda sigurna za razine iznad 20. | Ispraviti komentar u „all levels”. |
