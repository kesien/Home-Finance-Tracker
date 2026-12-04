# Bővítés – Egyéb költségek (havi egyösszegű mező)

## Mi készült
- **Új havi mező:** `Egyéb költségek` (pl. vásárlások, apróbb költések) – egyetlen, szabadon átírható összeg hónaponként, a készpénz mezőhöz hasonlóan a Hónap nézetben.
- **Számolás (`logic.js › summarize`):** az összeg a **kiadás része**: növeli az összes kiadást, csökkenti a fennmaradót. Nem része a „hátralévő (nem fizetett)” összegnek (már elköltött), és nem tartozik kategóriába, ezért a kategória-összegekben nem szerepel.
- **Összes pénz:** nem változik – az egyéb költség kiadás, nem vagyonelem.
- **Új hónap:** 0-ról indul, nem másolódik (változó jellegű, mint a változó bevétel).
- **Előrejelzés:** minden jövő hónap kiadásához hozzáadódik az egyéb költségek **átlaga** (az utolsó N hónap, N = Beállítások › átlag; ugyanaz a szabály, mint a változó bevételnél, de a 0 értékű – még ki nem töltött – hónapok kimaradnak, hogy a frissen létrehozott hónap ne húzza le az átlagot). Új kártya az Előrejelzés oldalon.
- **Séma:** 4. migráció (`months.other_costs`, `CHECK >= 0`, alapérték 0); a meglévő hónapok 0-ról indulnak. A frissítés előtt az app automatikusan másolatot készít (lásd negyedéves bővítés).
- **API / export / import:** `PATCH /api/months/:év/:hó` `{ otherCosts }` (nemnegatív egész, részleges PATCH nem nullázza); a hónap-, lista- és statisztika-válaszban `otherCosts`. A korábbi exportok (mező nélkül) betölthetők, 0-ként.
- **Felület:** Hónap nézet: szerkeszthető „Egyéb költségek” kártya; Főoldal: kártya; Hónapok › összehasonlítás: „Ebből egyéb költségek” sor.

## Döntések
- Egyetlen összeg havonta, nem tételes lista – a felhasználó kérése szerint.
- Negatív érték nem engedett (a felület vissza is állítja az előző értéket).

## Kimaradt / későbbre
- A kategória-diagramokon az egyéb költségek nem jelennek meg külön szeletként (nincs kategóriája), így a kategóriák összege kisebb lehet az összes kiadásnál.
- A statisztika trend-diagramjának „kiadás” vonala már tartalmazza, külön vonal nincs.
