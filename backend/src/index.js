import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { startBackupScheduler, backupsIdle, backupBeforeMigration } from './backup.js';
import { navConfigFromEnv, createNavClient } from './nav.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const dbFile = process.env.DB_FILE ?? path.resolve(here, '../../data/finance.db');
const backupDir = process.env.BACKUP_DIR ?? path.resolve(here, '../../data/backups');
const staticDir = process.env.STATIC_DIR ?? path.resolve(here, '../../frontend/dist');

const db = openDb(dbFile, {
  // Meglévő adatbázis séma-frissítése előtt másolat (a migráció tábla-újraépítést is végezhet).
  beforeUpgrade: (conn, from) => console.log(`Séma-frissítés előtti mentés: ${backupBeforeMigration(conn, backupDir, from)}`),
});
const navCfg = navConfigFromEnv();
const app = createApp({ db, staticDir, backupDir, nav: navCfg ? createNavClient(navCfg) : null });
console.log(navCfg ? 'NAV Online Számla kapcsolat: be van állítva' : 'NAV Online Számla kapcsolat: nincs beállítva (NAV_LOGIN, NAV_PASSWORD, NAV_SIGN_KEY, NAV_TAX_NUMBER)');
const server = app.listen(port, '0.0.0.0', () =>
  console.log(`Szerver: http://0.0.0.0:${port}`),
);

const stopBackups = startBackupScheduler({ db, dir: backupDir });

// NAV-szinkron: induláskor és 6 óránként; hiba esetén naplóz, de nem állítja le az appot (az állapot a felületen is látszik).
let navTimer;
let navFirstRun;
if (navCfg) {
  const syncNow = () => app.locals.tax.sync().then((r) => console.log(`NAV-szinkron kész: ${r.fetched} számla`)).catch((e) => console.error(`NAV-szinkron sikertelen: ${e.message}`));
  navFirstRun = setTimeout(syncNow, 5000);
  navFirstRun.unref();
  navTimer = setInterval(syncNow, 6 * 60 * 60 * 1000);
  navTimer.unref();
}

// Szabályos leállítás (docker stop): szerver és DB lezárása, hogy a WAL checkpoint megtörténjen.
function shutdown() {
  stopBackups();
  clearInterval(navTimer);
  clearTimeout(navFirstRun);
  server.close(async () => {
    await backupsIdle();
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
