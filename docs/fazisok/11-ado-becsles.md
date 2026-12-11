# Bővítés – Átalányadó-becslés (NAV Online Számla)

## Mi készült
- **NAV-kliens (`backend/src/nav.js`):** a NAV Online Számla API v3 `queryInvoiceDigest` műveletét hívja (csak kiállított, `OUTBOUND` számlák). Kérés-összeállítás, aláírás (SHA3-512), válasz-feldolgozás. Csak olvasás: semmit nem küld be a NAV-nak.
- **Szinkron (`taxservice.js`):** az első futás az előző év elejétől (vagy `NAV_SYNC_FROM`-tól) tölt, 31 napos szeletekben (a NAV max. 35 napot enged), lapozva. Későbbi futások az utolsó sikeres szinkron előtti 45 naptól, hogy a visszadátumozott vagy később feltöltött számlák se maradjanak ki. Sorszám szerint felülír, ezért idempotens. Egyszerre egy futhat. Induláskor és 6 óránként automatikus, plusz kézi gomb.
- **Számítás (`tax.js`, tiszta logika):** lásd README › Adóbecslés. A járulék negyedéves (a negyedév összege három hónapra egyenlően), az szja havonta az éves kumulált teher változása szerint; az adómentes sáv mindhárom tételre vonatkozik.
- **Séma:** 5. migráció: `invoices` tábla + az adó-beállítások alapértékei a `settings` táblában.
- **API:** `GET /api/tax?year=`, `GET /api/tax/invoices?year=&month=`, `PUT /api/tax/settings`, `POST /api/tax/sync`.
- **Felület:** új „Adó” oldal (évváltóval): NAV-állapot és szinkron gomb, a hónapra félretenni való, éves összesítők, negyedéves és havi táblázat, kulcsok szerkesztése.
- **Export/import:** az adó-beállítások benne vannak (`tax`), a régi exportok alapértékekkel betölthetők. A számlák nincsenek benne (a NAV-ból újra letölthetők), az import nem törli őket.

## Döntések
- A bevétel a **kiállítás dátuma** szerint számít (a felhasználó kérése és a könyvelő módszere), a **nettó** Ft-összeg alapján.
- A kulcsok (költséghányad, szja, tb, szocho) és az adómentes határ beállítások, nem beégetett értékek: évente változnak.
- A NAV-kulcsok kizárólag környezeti változókban élnek (`.env`), sosem az adatbázisban vagy az exportban.
- Az app belépés nélkül, a helyi hálózaton fut: aki eléri, látja a számlaösszegeket. Ezt a README biztonsági figyelmeztetése is rögzíti.

## Ellenőrzés és korlátok
- Az aláírás-számítás a NAV hivatalos mintájával egyező értéket ad (egységteszt). A felhőkörnyezetből a NAV nem érhető el, ezért a valódi API-hívást **még nem próbáltuk éles/teszt adattal**; a kliens mockolt válaszokkal tesztelt. Az első valódi futásnál a hibaüzenet az Adó oldalon látszik.
- A módosító és stornó okiratok digestjében szereplő összeget az okirat saját eltéréseként kezeljük (a bevétel a számla és az okiratok összege). Valódi adaton érdemes összevetni a NAV felületével.
- A bevétel a kiállítás szerinti, nem a beérkezett összeg. Ha a könyvelő a beérkezett összegre tér át, ez módosítást igényel (a letöltött adat tartalmazza a `payment_date`-et).
- Ha a NAV egyetlen tétele értelmezhetetlen (pl. devizás számla Ft-összeg nélkül), a szinkron hibával megáll, és a hiba az Adó oldalon látszik; ez tudatos: inkább látható hiba, mint csendesen hibás bevétel.
- A letöltés kiállítási dátum szerint megy: egy 45 napnál régebbi dátumú, de később feltöltött okirat kimaradhat (követő feladat: `insDate` alapú lekérdezés).
- Az adókulcsok nem évhez kötöttek; a más évekre mutatott nézet a mostani értékekkel számol (a felület figyelmeztet).
- Nem számol bevételi értékhatárral, minimális járulékalappal, kedvezményekkel és több tevékenységi kör különböző költséghányadával.
