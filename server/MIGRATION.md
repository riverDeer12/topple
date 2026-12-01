# Topple – selidba na novi server

Upute za Claude Code (ili čovjeka) na novom Windows serveru s IIS-om. Stari server (31.147.206.142)
prestao je raditi 1. 12. 2026. Topple se seli na novi server (31.147.206.95), na kojem već rade
Apex Performance i Rimap.

Osnovna instalacija je ista kao u `server/README.md` i radi je `server/install.ps1`. Ovdje su samo
razlike za ovaj server i ono što treba vratiti iz sigurnosne kopije.

## Pravila

- **Ne diraj ništa što nije Topple**: druge IIS stranice i app poolove (Apex Performance, Rimap),
  njihove bindinge i certifikate, druge servise, zakazane zadatke, GitHub runnere, SQL baze.
  Ako nisi siguran pripada li nešto Toppleu, pitaj vlasnika.
- Tajne (SMTP lozinka, Appleov `.p8` ključ, Google servisni račun `.json`, Google OAuth klijent)
  daje vlasnik dok radiš. Nikad ih ne ispisuj u cijelosti, ne commitaj i ne stavljaj nigdje osim
  u `C:\inetpub\topple-data` preko naredbi ispod.
- Kod na serveru se ne uređuje: `C:\inetpub\wwwroot\topple` je git checkout grane `main` i
  zakazani zadatak ga prepisuje.
- Nakon svakog koraka ukratko javi vlasniku što je napravljeno i što je provjereno.

## Što Topple ima na serveru

| Što | Gdje |
|---|---|
| Kod (git, grana `main`) | `C:\inetpub\wwwroot\topple`; IIS poslužuje `...\topple\web` |
| IIS stranica i app pool | `topple`, host `topple.rdd.software`, port 80 (+ 443 nakon certifikata) |
| API | Windows servis `topple` (NSSM, `node server\server.js`), sluša na `127.0.0.1:8787` |
| Podaci (izvan weba) | `C:\inetpub\topple-data`: `topple.db`, `vapid.json`, `smtp.json`, `gdrive.json`, `apple.json`, `play.json`, zapisi |
| Zakazani zadaci | **Topple update** (svake 2 min, `server\update.ps1`), **Topple backup** (dnevno 4:30) |
| DNS | Namecheap, domena `rdd.software`, A zapis `topple` (mijenja vlasnik) |

## Koraci

### 1. Programi

Provjeri što je već instalirano (server ima IIS, URL Rewrite, Node, Git, Certify The Web zbog
Apexa) i instaliraj samo ono što nedostaje:

- **Node.js 22.5 ili noviji** (`node -v`). Ako je instaliran Node 20 zbog Apexovih buildova,
  pitaj vlasnika prije nadogradnje; Node 22 LTS je kompatibilan s Apexovim Angular buildom, ali
  Apexov runner nakon toga treba jedan zeleni deploy na testu kao provjeru.
- **Git for Windows**.
- **IIS URL Rewrite 2.1**.
- **IIS Application Request Routing 3.0 (ARR)**. `install.ps1` uključuje ARR proxy na razini
  servera; to samo omogućuje prosljeđivanje, ne mijenja ništa na drugim stranicama koje ga ne koriste.
- **NSSM**: `win64\nssm.exe` u `C:\Windows\System32`.

Provjeri da port **8787** nije zauzet: `Get-NetTCPConnection -LocalPort 8787 -ErrorAction SilentlyContinue`.
Ako jest, koristi drugi port (`install.ps1 -Port 8788`) i reci vlasniku, jer `web/web.config`
prosljeđuje na 8787 pa ga onda treba promijeniti u repozitoriju.

Provjeri vremensku zonu servera (`Get-TimeZone`): sigurnosna kopija ide u 4:30 po vremenu servera.

### 2. Baza iz sigurnosne kopije

Na Google Driveu vlasnika, mapa **RDD → DB_Backups → Topple** (ili mapa **Topple** koju je napravila
skripta), su dnevne kopije `topple-GGGG-MM-DD.db` (obična SQLite datoteka, nije šifrirana).
Najnovija je `topple-2026-12-01.db` (od 1. 12. u 4:30, prije pada servera).

1. Vlasnik preuzme najnoviju datoteku i stavi je na server, npr. u `C:\topple-restore\`.
2. Napravi `C:\inetpub\topple-data` i kopiraj datoteku kao `C:\inetpub\topple-data\topple.db`.
   Ovo napravi **prije** `install.ps1`, inače API pri prvom pokretanju napravi praznu bazu.
3. Provjera (Node 22.5+ ima ugrađen SQLite):

   ```powershell
   node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('C:/inetpub/topple-data/topple.db',{readOnly:true});for(const t of ['users','guests','scores','plays','admins'])try{console.log(t,d.prepare('SELECT COUNT(*) n FROM '+t).get().n)}catch(e){console.log(t,e.message)}"
   ```

   Javi vlasniku brojeve (koliko igrača, gostiju, rezultata).

Ako se stari server vrati prije nego što je selidba gotova, uzmi s njega cijelu mapu
`C:\inetpub\topple-data` (uz zaustavljen servis `topple`): tada se ne gubi ništa od 1. 12. i
vraćaju se i sve `.json` datoteke iz koraka 5.

### 3. Instalacija

PowerShell kao Administrator:

```powershell
Invoke-WebRequest https://raw.githubusercontent.com/riverDeer12/topple/main/server/install.ps1 -OutFile $env:TEMP\topple-install.ps1
powershell -ExecutionPolicy Bypass -File $env:TEMP\topple-install.ps1 `
  -GoogleIosClientId "224195062999-lqe0avqbcb952jbus9tu23nsfu05jv3l.apps.googleusercontent.com" `
  -AppleServiceId "software.rdd.topple.signin" `
  -GoogleClientId "<web client ID od vlasnika>"
```

- `-GoogleClientId` je **Web** OAuth klijent iz Google Cloud projekta Topple (APIs & Services →
  Credentials, tip „Web application”, počinje s `224195062999-`). Nije tajna, ali nije u
  repozitoriju; vlasnik ga kopira iz konzole. Ako ga još nema, izostavi parametar i pokreni skriptu
  ponovno kad ga dobiješ (ostali ID-jevi ostaju).
- iOS client ID je iz `ios/project.yml`, Services ID iz `android/README.md`.

Skripta preskače gotove korake i nakon svakog provjeri da radi. Na kraju:

```powershell
Get-Service topple
Invoke-WebRequest http://127.0.0.1:8787/api/health -UseBasicParsing | Select-Object -Expand Content
Invoke-WebRequest http://localhost/api/health -Headers @{Host='topple.rdd.software'} -UseBasicParsing | Select-Object -Expand Content
```

Druga adresa može vratiti preusmjeravanje na HTTPS (`web.config`); to je u redu dok nema certifikata.

### 4. DNS (vlasnik, Namecheap)

Namecheap → Domain List → **rdd.software** → Advanced DNS: A zapis s Hostom **`topple`**
promijeni (ne dodaj novi) na **31.147.206.95**. Ostale zapise `rdd.software` ne dira.
Provjera: `Resolve-DnsName topple.rdd.software -Server 1.1.1.1` vraća 31.147.206.95.

### 5. Certifikat

Na serveru je **Certify The Web** (koristi ga Apex): novi certifikat za `topple.rdd.software`,
HTTP validacija, binding 443 sa SNI na stranicu `topple`, automatska obnova. Ne diraj certifikate i
bindinge drugih stranica. (win-acme iz `README.md` radi isto, ali ne instaliraj dva alata.)

### 6. Postavke koje nisu u bazi

Te datoteke su bile samo na starom serveru u `C:\inetpub\topple-data` i nisu u sigurnosnoj kopiji.
Svaku postavi naredbom (sve s `--db C:\inetpub\topple-data\topple.db`, iz mape
`C:\inetpub\wwwroot\topple`):

| Datoteka | Čemu služi | Kako |
|---|---|---|
| `smtp.json` | e-mail „Zaboravljena lozinka” | `node server\admin.js set-smtp <host> <port> <korisnik> '<lozinka>' "Topple <info@rdd.software>"`, pa `node server\admin.js test-mail <vlasnikov e-mail>`; podatke daje vlasnik |
| `apple.json` | poništavanje Apple prijave pri brisanju računa (Apple to traži) | `node server\admin.js set-apple <teamId> <keyId> <putanja do AuthKey_….p8>`; `.p8` daje vlasnik, nakon toga ga obriši s diska izvan `topple-data` |
| `play.json` | provjera kupnje Topple Plus na Google Playu | `node server\admin.js set-play <putanja do servisnog računa .json>`; vlasnik ga ima (isti servisni račun kao GitHub tajna `PLAY_SERVICE_ACCOUNT_JSON`, ili novi ključ u Google Cloudu) |
| `gdrive.json` | slanje sigurnosnih kopija na Google Drive | korak 7 |
| `vapid.json` | podsjetnik za dnevnu (Web Push) | vidi ispod |

**`vapid.json`**: API pri prvom pokretanju napravi novi ključ. Stare pretplate na podsjetnik
napravljene su starim ključem i s novim ne rade (push servisi ih odbijaju). Ako se stari server
vrati, kopiraj njegov `vapid.json` preko novog i ponovno pokreni servis (`Restart-Service topple`):
tada sve pretplate rade dalje. Ako se ne vrati, pitaj vlasnika da obrišeš stare pretplate
(`DELETE FROM push_subs`); igrači koji žele podsjetnik uključe ga ponovno u izborniku.

Administrator za `/admin` je u bazi (tablica `admins`), pa dolazi s kopijom. Ako se vlasnik ne
može prijaviti: `node server\admin.js set-admin <ime> '<lozinka>' --db ...` (lozinku upisuje vlasnik).

### 7. Sigurnosna kopija na Google Drive

Zadatak **Topple backup** napravi `install.ps1`. Za slanje na Drive (README, odjeljak
„Sigurnosne kopije na Google Drive”):

1. Vlasnik u Google Cloudu (projekt Topple) → Google Auth Platform → Clients otvori klijent
   **Topple backup** (Desktop app) i preuzme JSON; ako se tajna klijenta više ne može preuzeti,
   doda novu tajnu (**Add secret**) ili napravi novi Desktop klijent. Datoteku stavi u
   `C:\inetpub\topple-data\gdrive-client.json`.
2. `node server\gdrive-auth.js C:\inetpub\topple-data\gdrive-client.json --db C:\inetpub\topple-data\topple.db`
   ispiše poveznicu; vlasnik je otvori, dopusti pristup i zalijepi adresu `http://127.0.0.1:53682/?code=...`.
3. Proba: `node server\backup.js C:\inetpub\topple-data\topple.db`, pa provjeri
   `C:\inetpub\topple-data\backup.log` i da se na Driveu pojavila nova datoteka s današnjim datumom.

Skripta s dozvolom `drive.file` ne vidi mapu koju je napravio stari server, pa će napraviti novu
mapu **RDD → DB_Backups → Topple**. Vlasnik je kasnije može spojiti sa starom.

### 8. Provjere

- `https://topple.rdd.software` otvara igru, `https://topple.rdd.software/api/health` vraća `{"ok":true,...}`.
- `https://topple.rdd.software/api/leaderboard?mode=campaign` vraća igrače iz kopije.
- Prijava postojećim računom (vlasnik), `/admin` radi.
- `https://topple.rdd.software/api/config` sadrži Google client ID i `appleWeb` (ako su postavljeni).
- `Get-ScheduledTask 'Topple update','Topple backup'` postoje; `C:\inetpub\topple-data\update.log`
  bilježi provjeru svake 2 minute.
- `C:\inetpub\topple-data\api.log` bez grešaka.
- Apex i Rimap stranice i dalje rade kao prije (brza provjera da im ništa nije promijenjeno).

### 9. Predaja

Javi vlasniku: što radi, koje postavke iz koraka 6 i 7 još čekaju na njega, i što nije uspjelo.
Podsjeti ga da u repozitoriju ažurira IP adresu u `server/README.md` i `CLAUDE.md` (31.147.206.142 → 31.147.206.95).
