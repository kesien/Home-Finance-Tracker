# Változásnapló

## 2026-11-06
- Fázis 0: projektváz (backend, frontend, SQLite kapcsolat, Docker Compose, lint, teszt).

## 2026-11-06
- Fázis 1: séma, hónap/bevétel/kiadás/kategória/beállítás API, hónap-másolás, éves/lejáratos tételek, átlag, kifizetve; egység- és API-tesztek.

## 2026-11-06
- Fázis 2: sötét téma, reszponzív navigáció, Hónap nézet (bevétel/kiadás CRUD, gyors kifizetve), kategóriakezelés.

## 2026-11-06
- Fázis 2 mergelve (3 review kör után).
- Fázis 3: hónaplista, új hónap létrehozása, hónapok összehasonlítása, előjeles egyenlegmezők.

## 2026-11-06
- Fázis 3 mergelve.
- Fázis 4: főoldal kártyákkal és közelgő kiadásokkal, `/api/stats`, havi trend, bevételi összetétel és kategória diagramok.

## 2026-11-06
- Fázis 4 mergelve.
- Fázis 5: 12 hónapos előrejelzés (`/api/forecast`), küszöb-figyelmeztetés, vonaldiagram és táblázat.

## 2026-11-06
- Fázis 5 mergelve.
- Fázis 6: napi automatikus mentés (30 megőrzése), JSON export/import (atomikus, import előtti mentéssel), Beállítások oldal.

## 2026-11-06
- Fázis 6 mergelve.
- Fázis 7: végleges Dockerfile (nem-root), teljes README, böngészős füstteszt, elfogadási kritériumok ellenőrzése.

## 2026-11-07
- Készpénz egyenleg: új havi mező (migrációval), „Összes pénz” kártyák, az előrejelzés kiindulóegyenlege és az export/import is tartalmazza.

## 2026-11-08
- Negyedéves kiadástípus (3 havonta ismétlődő, lejárattal), séma-migráció, előrejelzés, export/import és felület.

## 2026-12-04
- Egyéb költségek: új, szabadon átírható havi egyösszegű kiadás-mező (migrációval); része a kiadásnak és a fennmaradónak, az előrejelzés az átlagával számol; export/import, összehasonlítás és főoldal is tartalmazza.

## 2026-12-11
- Átalányadó-becslés: NAV Online Számla kapcsolat (kiállított számlák, csak olvasás), Adó oldal (negyedéves járulék, havi szja, félretenni való), beállítható kulcsok és adómentes sáv, 5. séma-migráció.
