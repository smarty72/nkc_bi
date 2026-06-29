# NKC BI - contextvragen voor ontwikkelaar

Doel: niet alle businesslogica opnieuw documenteren, maar alleen de punten waar de BI-agent nu nog moet gokken. Als deze vragen kort worden beantwoord, kan de agent veel betrouwbaarder dashboards bouwen zonder dat de ontwikkelaar een volledig handboek hoeft te schrijven.

## Graag antwoord geven in dit format

Per onderwerp is een kort antwoord genoeg:

* Collectie/veld(en): bijvoorbeeld `MATCHES.status\\\_offered`
* Businessbetekenis: wat betekent dit in gewone NKC-taal?
* Geldige waarden: welke waarden kunnen voorkomen en welke moeten samen worden genomen?
* Datumveld: welk veld bepaalt de periodefilter?
* Telniveau: tellen we events, unieke organisaties, unieke dossiers of unieke bezoekers?
* Filters: moeten test, intern, deleted, inactive of archived records eruit?
* Voorbeeld: 1 of 2 record-id's die het juiste gedrag tonen, indien handig.

## Al bevestigd, niet opnieuw uitzoeken

Deze regels zijn al verwerkt in de tool/context:

* Leveranciers zijn `organisation` documenten met `type == "supplier"`.
* Toon leveranciers met `supplier.name` / `organisation.name`, nooit met technische ids.
* `CLICKS.type == "profile"` betekent profielclicks: clicks naar/op het leveranciersprofiel.
* `CLICKS.type == "display"` betekent lijstweergaven/views: leverancier is getoond in overzichtslijsten.
* Voor supplier-click analyses is `CLICKS.\\\_to` de leverancier wanneer `\\\_to` naar een supplierorganisatie verwijst.
* Shortlist service komt uit de zoekende organisatie: `organisation.customer\\\_type/customer\\\_typ == "nkc"`.
* Longlist service komt uit de zoekende organisatie: `organisation.customer\\\_type/customer\\\_typ == "own"`.
* Voor aangeboden/geleverd in de service-dossier vraag is `MATCHES` de gebeurtenislaag.
* Voor die vraag is `MATCHES.\\\_from` de zoekende organisatie en `MATCHES.\\\_to` de leverancier.
* `MATCHES.result` is niet de primaire bron voor longlist/shortlist service.
* `MATCHES` heeft geen directe dossier-id; huidige beste route is via `MATCHES.\\\_from -> DOSSIERS.\\\_from -> dossier`.

## P0 - blokkeert betrouwbare directie-overzichten

### 1\. Algemene datumstrategie

Vraag: welk datumveld is per hoofdcollectie leidend voor rapportages?

Nodig voor:

|Domein|Mogelijke velden|Gewenste keuze|
|-|-|-|
|Organisaties|`organisation.\\\_created`, `status\\\_\\\*`, `customer\\\_type\\\_\\\*`, `lifecycle\\\_date`, `status\\\_date`|Welke datum is "ontstaan", "status bereikt" en "actueel"?|
|Dossiers|`dossier.date`, `dossier.\\\_created`, `DOSSIERS.date`|Welke datum telt als dossierdatum?|
|Leads|`LEADS.\\\_created`, `LEADS.date`, `LEADS.user.date`, `LEADS.status\\\_\\\*`, `LEADS.result\\\_\\\*`|Welke datum telt voor leadinstroom en pipeline?|
|Matches|`MATCHES.\\\_created`, `MATCHES.date`, `MATCHES.status\\\_\\\*`, `MATCHES.result\\\_\\\*`, `MATCHES.delivered`|Welke datum telt per matchstatus?|
|Favorites|`FAVORITES.date`, `FAVORITES.\\\_created`, `FAVORITES.\\\_creatd`, `FAVORITES.result\\\_\\\*`|Welke datum telt als favoriet/shortlistmoment?|
|Clicks/views|`CLICKS.date`, `CLICKS.\\\_created`|Welke datum is betrouwbaar voor website-interacties?|

Waarom dit belangrijk is: zonder vaste datumstrategie kan dezelfde vraag per visual andere aantallen geven.

### 2\. Standaardfilters voor schone BI-data

Vraag: welke records moeten standaard uitgesloten worden?

Te bevestigen:

* Testdata: velden zoals `test`, `visible`, `\\\_status`, `status`, `state`, `deleted`, `archived`.
* Interne NKC-gebruikers of medewerkers.
* Demo-, import-, backup- of migratierecords.
* Dubbele of incomplete records.
* Inactieve leveranciers.

Gewenst antwoord: per collectie een simpele regel, bijvoorbeeld "sluit `test == true` uit bij `TAGS`, `SUPPLIERS`, `FEED`, maar niet bij ..."

### 3\. Definitie van "alle leveranciers"

Vraag: welke leveranciers moeten in standaardoverzichten zitten?

Opties die nu in data kunnen voorkomen:

* `organisation.type == "supplier"`
* leveranciers met `SUPPLIERS` edge
* leveranciers met `MATCHES`
* leveranciers met `CLICKS`
* inactive/archived suppliers
* test suppliers

Gewenst antwoord:

* Standaarddefinitie voor "alle leveranciers".
* Of leveranciers met nul events getoond moeten worden.
* Of inactive/archived/test leveranciers standaard uitgesloten moeten worden.

### 4\. Dossierdefinitie en uniek tellen

Vraag: wat is een "dossier" precies en hoe moet de agent uniek tellen?

Te bevestigen:

* Is `dossier` document altijd de echte dossier-entiteit?
* Is `DOSSIERS: organisation -> dossier` altijd de juiste koppeling?
* Kan een zoekende organisatie meerdere dossiers tegelijk hebben?
* Hoe moet een `MATCHES` record aan precies een dossier worden gekoppeld als `MATCHES` geen dossier-id heeft?
* Als meerdere dossiers bij dezelfde zoekende organisatie horen, welke moet dan aan de match worden gekoppeld?

Waarom dit belangrijk is: de huidige workaround kan bij meerdere dossiers per organisatie tot overschatting leiden.

### 5\. Leaddefinitie

Vraag: wat bedoelen jullie standaard met "lead"?

Mogelijke bronnen:

* `organisation.type == "lead"`
* `LEADS` edge
* `visitors` met `leadinfo`
* dossieraanvragen
* contactpersonen/bedrijven die nog geen dossier hebben

Gewenst antwoord:

* Standaarddefinitie voor "aantal leads".
* Definitie voor "nieuwe leads".
* Definitie voor "gekwalificeerde leads".
* Definitie voor "lead naar dossier".
* Definitie voor "lead naar leverancier/match".

### 6\. Matchstatussen en pipeline

Vraag: welke velden bepalen de status van een match?

Mogelijke velden:

* `MATCHES.status`
* `MATCHES.rating`
* `MATCHES.result`
* `MATCHES.status\\\_\\\*`
* `MATCHES.result\\\_\\\*`
* `MATCHES.profile`
* `MATCHES.delivered`

Gewenst antwoord:

* Welke velden zijn actueel statusveld?
* Welke velden zijn historische datumvelden?
* Welke waarden horen bij aangeboden, geselecteerd, geleverd, verloren, afgewezen?
* Moeten `rating` waarden zoals `offered` en `delivered` als status worden gezien of alleen als legacy signaal?

### 7\. Longlist/shortlist buiten service-dossier vraag

Vraag: als een directeur gewoon vraagt naar "longlist" of "shortlist", welke bron is leidend?

Mogelijke bronnen:

* `LEADS.result`, `LEADS.lead\\\_result`, `LEADS.result\\\_Longlist`, `LEADS.result\\\_Shortlist`
* `MATCHES.result\\\_shortlist`, `MATCHES.result\\\_Shortlist`, `MATCHES.status\\\_selected`
* `FAVORITES.result\\\_shortlist`, `FAVORITES.result\\\_Shortlist`, `FAVORITES.result\\\_selected`
* `organisation.customer\\\_type/customer\\\_typ` voor Longlist service / Shortlist service

Gewenst antwoord:

* Definitie voor longlist als trajectfase.
* Definitie voor shortlist als trajectfase.
* Definitie voor Longlist service / Shortlist service is al bevestigd, maar graag aangeven of die altijd apart moet blijven van trajectfase.

### 8\. Favorite-definitie

Vraag: wat betekent een `FAVORITES` edge in de business?

Te bevestigen:

* Is dit een favoriet van een zoekende partij?
* Is dit een shortlist-item?
* Is dit een interne NKC-selectie?
* Is dit een leverancier die zichtbaar is gemaakt?
* Welke richting is standaard: `organisation -> organisation`, `organisation -> space`, `space -> organisation`?
* Welke datum is leidend: `date`, `\\\_created`, `\\\_creatd` of `result\\\_\\\*`?

### 9\. Websitebron en marketingattributie

Vraag: hoe koppel je clicks/views/leads aan marketingbron?

Mogelijke velden:

* `visitors.source.\\\*`
* `CLICKS.source`
* `CLICKS.url`
* `visitors.as\\\_searchquery`
* UTM/gclid/referrer velden indien aanwezig

Gewenst antwoord:

* Welke bron is leidend voor kanaal/campagne?
* Moet attributie via visitor-id lopen?
* Is first-touch of last-touch gewenst?
* Moeten organisch, betaald, direct, referral en intern verkeer genormaliseerd worden?

### 10\. Typische periode-interpretatie

Vraag: hoe moet de agent vage periodes interpreteren?

Voorbeelden:

* "mei juni" = mei en juni van huidig jaar?
* "dit jaar" = kalenderjaar of rolling 12 maanden?
* "afgelopen maand" = vorige kalendermaand of laatste 30 dagen?
* Tijdzone: Europe/Amsterdam of UTC?

Gewenst antwoord: standaardregels zodat de agent niet steeds hoeft te vragen.

## P1 - hoge BI-waarde, niet altijd blokkerend

### 11\. Volledige mapping van `organisation.type`

Vraag: welke waarden kunnen voorkomen en wat betekenen ze?

Bekende/verwachte waarden:

* `supplier`
* `lead`
* `reference`
* `reseller`
* `consultant`
* mogelijk andere typen

Gewenst antwoord: lijst met waarden, businesslabel en of ze in directie-BI standaard mee mogen.

### 12\. Volledige mapping van `customer\\\_type` / `customer\\\_typ`

Vraag: welke UI-labels horen bij welke technische waarden?

Al bekend:

* Longlist service = `own`
* Shortlist service = `nkc`

Nog te bevestigen:

* Nieuwe aanmelding
* Gevalideerd
* Geidentificeerd
* Basis
* Clown
* eventuele extra waarden die niet in de UI zichtbaar zijn

Gewenst antwoord: volledige code -> label mapping, inclusief oude/legacy waarden.

### 13\. Organisatie-status en lifecycle

Vraag: welke velden bepalen de actuele status van een organisatie?

Mogelijke velden:

* `organisation.status`
* `organisation.\\\_status`
* `organisation.lifecycle`
* `organisation.lead\\\_status`
* `organisation.result`
* `status\\\_\\\*` velden zoals `status\\\_Klant`, `status\\\_Lead`, `status\\\_Geen`, `status\\\_Lost`

Gewenst antwoord:

* Actueel statusveld.
* Historische statusdatumvelden.
* Welke waarden samenvoegen of uitsluiten.

### 14\. Dossierstatus/fase/type

Vraag: hoe moeten `dossier.status`, `dossier.fase`, `dossier.type` en `dossier.dossier\\\_type` worden gelezen?

Gewenst antwoord:

* Welke is actueel?
* Welke is legacy?
* Welke waarden horen bij open, actief, gewonnen, verloren, afgerond?
* Welke waarden bepalen de funnel?

### 15\. Clicks/views: eventcount of uniek?

Vraag: wat is standaard bij views/clicks?

Te bevestigen:

* `CLICKS.type == "display"`: tel elke eventregel of dedupe per visitor/sessie/leverancier/dag?
* `CLICKS.type == "profile"`: tel elke click of unieke bezoekers?
* Moeten herhaalde displays in dezelfde sessie meetellen?
* Bestaat er een sessie-id of alleen visitor-id?

Standaardvoorstel als ontwikkelaar niets anders aangeeft: eventcount tonen als hoofd-KPI en unieke bezoekers als aparte secundaire KPI.

### 16\. Content en kennisbank

Vraag: wat is de beste definitie voor contentprestaties?

Mogelijke bronnen:

* `content`
* `article`
* `CONTENTS`
* `ARTICLES`
* `CLICKS`
* `TAGS`

Gewenst antwoord:

* Wat is een publicatie/artikel/pagina?
* Welke status betekent gepubliceerd?
* Welke datum is publicatiedatum?
* Hoe koppel je content aan software/categorie/leverancier?

### 17\. Tags, categorieen en branches

Vraag: welke taxonomie is leidend?

Mogelijke bronnen:

* `tag`
* `TAGS`
* `TAGS\\\_BU`
* `question`
* `REQUIREMENTS`
* `code\\\_sbi`
* `code\\\_sic`
* velden op `visitors` zoals `branche.\\\*`, `category.\\\*`

Gewenst antwoord:

* Welke bron is leidend voor softwarecategorie?
* Welke bron is leidend voor branche?
* Welke bron is leidend voor eisen/wensen?
* Mag de agent string- en arrayvarianten automatisch normaliseren?
* Moet `TAGS\\\_BU` genegeerd worden behalve bij historische analyses?

### 18\. Activiteiten/feed/eigenaarschap

Vraag: hoe moeten activiteiten, taken en owners worden gebruikt in BI?

Mogelijke bronnen:

* `activity`
* `FEED`
* `OWNERS`
* `TO`
* `FROM`
* `person`

Gewenst antwoord:

* Wat telt als activiteit?
* Wat telt als afgerond?
* Welke datum is activiteitsdatum?
* Hoe koppel je activiteit aan dossier, organisatie en medewerker?
* Welke medewerkerdata mag in directie-overzichten zichtbaar zijn?

### 19\. Orders/transacties/credits

Vraag: zijn omzet/credits/commerciele cijfers betrouwbaar aanwezig?

Mogelijke bronnen:

* `transaction`
* `TRANSACTIONS`
* `order`
* `ORDERS`
* velden zoals `\\\_credits`, `credits`, `saldo`

Gewenst antwoord:

* Zijn deze collecties actueel bruikbaar?
* Wat betekent credit/saldo?
* Is er een koppeling naar leverancier, klant of dossier?
* Of moeten commerciele cijfers voorlopig buiten scope blijven?

### 20\. Privacyregels voor directie-BI

Vraag: welke persoonsgegevens mogen getoond worden?

Te bevestigen:

* Namen van contactpersonen.
* E-mailadressen.
* Telefoonnummers.
* Notes/beschrijvingen in `note`, `notes`, `description`.
* Visitordata en leadinfo.
* Medewerker/user velden.

Gewenst antwoord: "toon standaard wel/niet" per type veld. Directie mag alles zien, maar de tool moet niet onnodig gevoelige details in rapporten zetten.

## P2 - handig voor later, niet nodig voor eerste betrouwbare BI

### 21\. Legacy en backupbronnen

Vraag: wanneer mogen legacy/backupcollecties worden gebruikt?

Voorbeelden:

* `x\\\_matches`
* `TAGS\\\_BU`
* lege/waarschijnlijk oude collecties zoals `order`, `ORDERS`, `TRANSACTIONS`, `type`, `log`, `CC`, `STUDENTS`

Gewenst antwoord: standaard negeren of alleen gebruiken bij expliciete historische vragen?

### 22\. Normalisatie van schrijfwijzen en typfouten

Vraag: welke typfouten/varianten mogen automatisch worden samengevoegd?

Bekende varianten:

* `customer\\\_type` en `customer\\\_typ`
* `\\\_created` en `\\\_creatd`
* `result\\\_shortlist` en `result\\\_Shortlist`
* `status\\\_Lost` en `status\\\_lost`
* `status\\\_Klant`, `status\\\_Lead`, `status\\\_Geen`
* `ohtend` als mogelijke typfout van ochtend
* `ERP` en `erp`

Gewenst antwoord: welke varianten mogen als gelijk worden behandeld en waar moet de agent expliciet melden dat is genormaliseerd?

### 23\. Rapportagestandaarden

Vraag: wat moet een directie-overzicht standaard tonen?

Te bevestigen:

* Top N of altijd alle rijen?
* Moeten nulwaarden zichtbaar zijn?
* Moeten totals altijd bovenaan?
* Moet bronlogica standaard verborgen blijven en alleen op aanvraag zichtbaar worden?
* Welke exportvorm is leidend: print/PDF, HTML, later e-mailrapport?

### 24\. Kwaliteitschecks per query

Vraag: welke automatische datachecks moet de agent altijd doen?

Voorbeelden:

* Aantal records zonder datum.
* Aantal records zonder leveranciernaam.
* Aantal records met technische id als fallback.
* Aantal records met meerdere mogelijke dossiermatches.
* Aantal records dat door filters is uitgesloten.

Gewenst antwoord: welke checks zijn nuttig voor directie en welke zijn alleen intern/debug?

## Kortste route naar betere output

Als de ontwikkelaar weinig tijd heeft, laat hem dan eerst alleen deze 10 vragen beantwoorden:

1. Datumstrategie per hoofdcollectie.

&#x09;Belangrijkste datum gebonden collecties krijgen een date veld mee. Zoals MATCHES, FEED, activity, organisation. Alle records die worden toegevoegd krijgen een \_created en een \_modified mee. Deze laatste update met elke wijziging. Daarnaast krijgt de MATCHES tabel ook een registratie daum me van de statussen en results bv status\_delivered: timestamp, result\_match: timestamp

1. Standaardfilters voor test/interne/inactieve data.

&#x09;Geen standaard filters voor inactieve data. Wel uniform filter: organisation.status in \['active','verified']

1. Definitie van "alle leveranciers".

&#x09;FOR supplier IN OUTBOUND 'space/nkc' SUPPLIERS

&#x09;FILTER supplier.status == 'active' AND supplier.type == 'supplier'

&#x09;RETURN supplier

&#x09;Levert alle actieve leveranciers op. supplier.type == 'supplier' is op dit moment al voldoende filter op organisation collection

&#x09;'space/nkc' is space separation zodat we ook ruimte hebben voor resellers

1. Definitie van "lead".

&#x09;FOR lead IN OUTBOUND 'space/nkc' LEADS

&#x09;FILTER POSITION(\['active','validated'],supplier.status) AND supplier.type == 'lead'

&#x09;RETURN lead

&#x09;Levert alle actieve leads op op. supplier.type == 'lead' is op dit moment al voldoende filter op organisation collection

1. Definitie van "dossier" en hoe matches aan dossiers gekoppeld moeten worden.

&#x09;Collectie dossier is de registratie van dossiergegevens

&#x09;Dossier is in principe een actieve lead met een concreet vraagstuk bestaande uit dossier gegevens in de branche, sector en functioniteiten vastgelegd in labels

&#x09;FOR lead IN OUTBOUND 'space/nkc' LEADS

&#x09;	FILTER POSITION(\['active','validated'],supplier.status) AND supplier.type == 'lead'

&#x09;	LET tags = (FOR tag IN lead OUTBOUND TAGS

&#x09;			RETURN KEEP(tag,'type','name'))

&#x09;RETURN MERGE(lead,{tags})

1. Betekenis van `MATCHES.status`, `rating`, `result`, `status\\\_\\\*`, `result\\\_\\\*`.

&#x09;status is voor aanbieding van match aan leverancier en heeft de volgende waarden

\[

&#x20;   { value: 'none', text: 'Geen' },

&#x20;

&#x20;   { id: -9, value: 'selected', color: 'medium',  text: 'Geselecteerd', known: true, anonimous: true, visible: false },

&#x20;   { id: -8, value: 'offered', color: 'warning', text: 'Aangeboden', known: false, anonimous: true, visible: true },

&#x20;   { id: -9, value: 'definitive',  text: 'Definitief', color: 'success', known: true, anonimous: false, visible: true },

&#x20;   { id: -5, value: 'reserve',  text: 'Reserve', color: 'warning', known: true, anonimous: false, visible: true },

&#x20;   { id: -4, value: 'ignored',  text: 'Niet gereageerd', color: 'warning', known: false, anonimous: false, visible: true },

&#x20;   { id: -2, value: 'dismissed', text: 'Afgewezen', color: 'danger', known: true, anonimous: true, visible: true, rating: 'mismatch' },

&#x20;   { id: 1, value: 'delivered', result: true, text: 'Deelnemen', color: 'success', known: true, anonimous: false, visible: true },

&#x20;   { id: 4, value: 'invoiced', result: true, text: 'Gefactureerd', color: 'success', known: true, anonimous: false, visible: true },

&#x20;   { id: 2, value: 'own', result: true, text: 'Eigen selectie', color: 'dark', known: true, anonimous: false, visible: true },

&#x20;   { id: 3, value: 'current', result: true, text: 'Huidige leverancier', color: 'dark', known: true, anonimous: false, visible: true },

&#x20; ]

result is resultat van match met lead:

\[

&#x20;   { value: 'none', text: 'Geen' },

&#x20;   { id: -50, value: 'favorite', color: 'medium', text: 'Favoriet' },

&#x20;   { id: -10, value: 'selected', color: 'warning', text: 'Longlist' },

&#x20;   { id: -1, value: 'shortlist', color: 'success', text: 'Shortlist' },

&#x20;   { id: 5, value: 'match', color: 'success', lead: true, text: 'Match', icon: thumbsUpOutline, button: 'Past goed', question: "Waarom Past deze oplossing goed?" , suppliers: true},

&#x20;   { id: 8, value: 'perfect', color: 'success', lead: true, text: 'Perfect', icon: thumbsUpOutline, icon2: thumbsUpOutline, button: 'Past geweldig', question: "Waarom Past deze oplossing geweldig?", suppliers: true},

&#x20;   { id: 10, value: 'won', color: 'success', lead: true, text: 'Gewonnen', icon: trophy},

&#x20;   { id: -1, value: 'mismatch', color: 'danger', lead: true, text: 'Mismatch', icon: thumbsDownOutline, button: 'Niet voor ons', question: "Waarom is deze oplossing niet voor jullie?" },

&#x20;   { value: null, color: 'medium', text: 'Onbekend' },

&#x20;   { value: 'top10', color: 'success', text: 'Top 10' },

&#x20;

&#x20;   { id: 9, value: 'lost', color: 'warning', lead: true, text: 'Verloren' },

&#x20; ]



1. Definitie van longlist/shortlist buiten de service-dossier context.

&#x09;lead.customer\_status == 'own' is longlister. Deze zijn, via MATCHES status 'selected', anoniem(anonimous=true) zichtbaar voor leverancier.

&#x09;lead.customer\_status == 'nkc' is shorlist. Deze worden , via MATCHES status 'offered', anoniem aangeboden aan leverancier. deze kunnen zij reserveren waarna zij door ons worden uitgeleverd en gefactureerd. Hierna is lead niet meer anoniem.



1. Betekenis en richting van `FAVORITES`.

&#x09;Elke organisatie kan een andere organisatie op favoriet zetten om te volgen en ook interne status bij te houden in de planner.(favoriet, In gesprek(selected), Shorlist, Gekozen(won) of afgevallen(lost))



1. Marketing/source-attributie.

&#x09;visitors registers the website visits as complete as posible. leadinfo attribute is added from leadinfo site. source attr conncets to google and michrosoft. intro: 'start' attribute is ..../selectiehulp/erp/start landing page url

"source": {

&#x20;   "gad\_campaignid": "21480656575",

&#x20;   "gad\_source": "1",

&#x20;   "gclid": "EAIaIQobChMIyMLgzZWJlQMV7bCDBx2mcQ9uEAAYAyAAEgJRuvD\_BwE",

&#x20;   "utm\_campaign": "\[NB] - Search - Broad Match - Software/Leverancier",

&#x20;   "utm\_id": "21480656575",

&#x20;   "utm\_medium": "cpc",

&#x20;   "utm\_source": "google"

&#x20; },

1. Periode- en tijdzoneregels.

&#x09;@Dave voor jou?

Met alleen deze antwoorden kan de BI-agent al veel minder vragen stellen, stabieler tellen en consistentere dashboards tonen.

