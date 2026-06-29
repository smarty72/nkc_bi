# NKC Business Overrides

Deze regels zijn handmatig bevestigd met NKC en moeten zwaarder wegen dan automatisch afgeleide databasecontext.

---

## -2. Algemene flexibiliteitsregel bij expliciete veldnamen

Als de gebruiker letterlijk bestaande collectie- of veldnamen noemt, bijvoorbeeld `dossier.situation.current` of `dossier.situation.new`, mag de agent die velden gebruiken voor een read-only overzicht, ook wanneer de businessbetekenis nog niet volledig in de NKC-context is uitgewerkt.

Voorwaarden:

- Gebruik alleen veldnamen die in schema/profiler/context voorkomen of door de gebruiker exact zijn opgegeven.
- Weiger niet puur omdat de businesslogica ontbreekt als de gebruiker exacte bestaande velden noemt.
- Geef een lagere `confidence` of duidelijke limitation wanneer de businessbetekenis door de gebruiker is aangeleverd en niet breder bevestigd is.
- Toon de bronlogica indien gevraagd.
- Gebruik dit nooit om velden of relaties te verzinnen.

---

## -1. Ontwikkelaar bevestigde kernregels

Deze regels komen uit de door de ontwikkelaar ingevulde top-10 contextvragen en moeten als primaire businesslogica worden gebruikt.

### -1.1 Datumstrategie

- Hoofdcollecties met tijdlijnrapportage krijgen waar mogelijk een `date` veld mee, onder andere `MATCHES`, `FEED`, `activity` en `organisation`.
- Alle nieuwe records krijgen `_created` en `_modified`.
- `_modified` wijzigt bij elke wijziging en is dus alleen geschikt voor wijzigingsanalyses, niet als standaard businessdatum.
- `MATCHES` bevat registratie/timestampvelden voor status- en resultmomenten, bijvoorbeeld `status_delivered` en `result_match`.
- Voor status-/resultvragen op `MATCHES` hebben de specifieke `status_*` en `result_*` timestampvelden voorrang boven `_created`.

### -1.2 Standaardfilters

- Er is geen standaardfilter voor inactieve historische data, tenzij de vraag om actuele/actieve lijsten gaat.
- Uniforme organisatiefilter voor schone actuele BI-lijsten: `organisation.status IN ["active", "verified"]`.
- Voor actuele leverancierslijsten is de `SUPPLIERS`-relatie vanaf `space/nkc` leidend. De ontwikkelaar noemde `supplier.status == "active"`, maar live validatie op deze clone toont vooral supplierstatussen zoals `prospect` en `customer`; gebruik dus niet blind een letterlijke `status == "active"` filter zolang die waarde niet gevuld is.
- Test/interne data alleen uitsluiten wanneer daar een expliciet veld of expliciete vraag voor is.

### -1.3 Alle leveranciers

Standaarddefinitie voor actieve NKC-leveranciers:

```aql
FOR supplier IN OUTBOUND "space/nkc" SUPPLIERS
  FILTER supplier.type == "supplier"
  RETURN supplier
```

Aanvullend:

- `space/nkc` is de space-separatie voor NKC.
- `supplier.type == "supplier"` is op dit moment meestal al voldoende als leverancierfilter op `organisation`, maar voor "alle leveranciers" heeft de route via `SUPPLIERS` vanaf `space/nkc` de voorkeur.
- In eventanalyses via `CLICKS` of `MATCHES` mag een direct gevonden leverancier worden gebruikt, maar filter dan minimaal op `supplier.type == "supplier"` en controleer bij actuele NKC-overzichten dat er een `SUPPLIERS` edge bestaat met `_from == "space/nkc"` en `_to == supplier._id`.

### -1.4 Leads

Standaarddefinitie voor actieve NKC-leads:

```aql
FOR lead IN OUTBOUND "space/nkc" LEADS
  FILTER lead.status IN ["active", "validated"]
  FILTER lead.type == "lead"
  RETURN lead
```

Let op: in het aangeleverde voorbeeld stond `supplier.status` binnen een `lead` loop; dit is semantisch verwerkt als `lead.status`.

### -1.5 Dossiers

- De collectie `dossier` is de registratie van dossiergegevens.
- Een dossier is in principe een actieve lead met een concreet vraagstuk.
- Dossiercontext bestaat uit dossiergegevens rond branche, sector en functionaliteiten, vastgelegd in labels/tags.
- Dossierverrijking loopt via de leadorganisatie en `TAGS`.

Voorkeursroute voor dossiercontext:

```aql
FOR lead IN OUTBOUND "space/nkc" LEADS
  FILTER lead.status IN ["active", "validated"]
  FILTER lead.type == "lead"
  LET tags = (
    FOR tag IN OUTBOUND lead TAGS
      RETURN KEEP(tag, "type", "name")
  )
  RETURN MERGE(lead, { tags })
```

### -1.6 MATCHES status en result

`MATCHES.status` beschrijft de aanbieding/afhandeling richting leverancier.

Belangrijke waarden:

| status | Businessbetekenis |
|---|---|
| `none` | Geen |
| `selected` | Geselecteerd |
| `offered` | Aangeboden |
| `definitive` | Definitief |
| `reserve` | Reserve |
| `ignored` | Niet gereageerd |
| `dismissed` | Afgewezen |
| `delivered` | Deelnemen / geleverd |
| `invoiced` | Gefactureerd |
| `own` | Eigen selectie |
| `current` | Huidige leverancier |

`MATCHES.result` beschrijft het resultaat van de match met de lead.

Belangrijke waarden:

| result | Businessbetekenis |
|---|---|
| `none` | Geen |
| `favorite` | Favoriet |
| `selected` | Longlist |
| `shortlist` | Shortlist |
| `match` | Match / past goed |
| `perfect` | Perfect / past geweldig |
| `won` | Gewonnen |
| `mismatch` | Mismatch |
| `top10` | Top 10 |
| `lost` | Verloren |

Gebruik `status_*` en `result_*` velden als historische timestampvelden voor wanneer een status/result is bereikt.

### -1.7 Longlist en shortlist buiten service-dossier rapportage

- `lead.customer_status == "own"` betekent longlister.
- Longlisters zijn via `MATCHES.status == "selected"` anoniem (`anonimous == true`) zichtbaar voor leveranciers.
- `lead.customer_status == "nkc"` betekent shortlist.
- Shortlist-leads worden via `MATCHES.status == "offered"` anoniem aangeboden aan leveranciers.
- Leveranciers kunnen shortlist-leads reserveren; daarna worden ze door NKC uitgeleverd en gefactureerd.
- Na uitlevering is de lead niet meer anoniem.

Let op: voor de eerder bevestigde "Type klant" service-dossier rapportage blijven `customer_type/customer_typ == "own"` en `"nkc"` leidend. Als `customer_status` beschikbaar is, mag dit als semantisch equivalent/aanvullend signaal worden gebruikt bij algemene longlist/shortlistvragen.

### -1.8 FAVORITES

`FAVORITES` betekent dat een organisatie een andere organisatie op favoriet zet om te volgen en/of intern status bij te houden in de planner.

Belangrijke plannerstatussen/resultaten:

- favoriet
- in gesprek / selected
- shortlist
- gekozen / won
- afgevallen / lost

### -1.9 Marketing/source-attributie

- `visitors` registreert websitebezoeken zo compleet mogelijk.
- `visitors.leadinfo` wordt toegevoegd vanuit Leadinfo.
- `visitors.source` bevat Google/Microsoft/UTM attributie, zoals `utm_source`, `utm_medium`, `utm_campaign`, `utm_id`, `gclid`, `gad_source` en `gad_campaignid`.
- `visitors.start` kan de landingpage bevatten, bijvoorbeeld `/selectiehulp/erp/start`.
- Voor marketingattributie van clicks/views/leads is koppeling via visitor-id de voorkeursroute: `CLICKS._from -> visitors`.

### -1.10 Periode en tijdzone

- Nog niet definitief beantwoord door ontwikkelaar.
- Voor nu blijft de tool vage periodes interpreteren met Europe/Amsterdam als gebruikerscontext.
- Als geen jaar wordt genoemd, gebruikt de tool het huidige kalenderjaar.
- "mei juni" betekent voorlopig mei en juni van het huidige kalenderjaar.

---

## 0. Hoogste prioriteit: leverancier shortlists/longlists per dossier

Deze businessregel is toegevoegd na validatie met de gebruiker en moet zwaarder wegen dan oudere, algemenere shortlist/longlist-paragrafen.

### 0.1 Wat de gebruiker bedoelt

Bij vragen zoals:

- "van alle leveranciers de aangeboden shortlist dossiers, daadwerkelijk geleverde shortlist dossiers en aangeboden longlist dossiers in 2026"
- "shortlist service dossiers per leverancier"
- "longlist service aangeboden per leverancier"
- "welke leveranciers kregen aangeboden/geleverde shortlist dossiers"

moet de agent dit interpreteren als een leveranciersrapport per leverancier, waarbij de servicecategorie uit het veld "Type klant" van de zoekende partij komt en aangeboden/geleverd uit de matchhistorie komt.

### 0.2 Bevestigde Type-klant mapping

De UI-filter "Type klant" hoort technisch bij de zoekende organisatie/klantcontext in `organisation`.

Gebruik:

- primair `organisation.customer_type`
- fallback/typfoutvariant `organisation.customer_typ`
- normaliseer case met `LOWER(TO_STRING(...))`

Bevestigde mapping:

| UI-label | Technische waarde |
|---|---|
| Nieuwe aanmelding | `new` |
| Gevalideerd | `validated` |
| Geidentificeerd | `identified` |
| Basis | `basic`, `basic_old` |
| Longlist service | `own` |
| Shortlist service | `nkc` |
| Clown | `clown` |

Voor deze rapportage geldt:

- shortlist service dossier = zoekende organisatie met `customer_type/customer_typ == "nkc"`
- longlist service dossier = zoekende organisatie met `customer_type/customer_typ == "own"`
- gebruik hiervoor niet `MATCHES.result` als primair shortlist/longlist-signaal
- `MATCHES.result` mag alleen aanvullend of als aparte dimensie getoond worden

### 0.3 Belangrijke routecorrectie

- Gebruik hiervoor niet primair `dossier.status`.
- Gebruik hiervoor niet primair vrije tekst/notities met "longlist service" of "shortlist service".
- De servicecategorie zit op de zoekende organisatie via `organisation.customer_type` of `organisation.customer_typ`.
- De gebeurtenislaag voor aangeboden/geleverd zit in `MATCHES`.
- `MATCHES._from` is de zoekende organisatie/klantcontext.
- `MATCHES._to` is de leverancier/softwareleverancier.
- De leverancier is een document in `organisation` met `type == "supplier"`.
- Voor actuele rapportages over "alle leveranciers" gebruikt de agent NKC-leveranciers: `supplier.type == "supplier"` en gekoppeld via `SUPPLIERS` vanaf `space/nkc`. Voor een volledige actieve leverancierslijst is de voorkeursroute `OUTBOUND "space/nkc" SUPPLIERS`.
- Voor zichtbare leverancierlabels altijd `supplier.name` gebruiken. Live veldcontrole: `supplier.name` is gevuld voor alle 807 supplierorganisaties. Gebruik `_key`, numerieke ids of `organisation/...` nooit als leveranciersnaam in output, behalve als technische noodfallback in bronlogica.

### 0.4 Statushistorie aangeboden/geleverd

Gebruik voor aangeboden/geleverd niet alleen de huidige status.

Voorkeursvelden op `MATCHES`:

- aangeboden datum: `MATCHES.status_offered`
- geleverd datum: `MATCHES.status_delivered`
- fallback aangeboden: `MATCHES.status == "offered"` met datum uit `MATCHES._created`
- fallback geleverd: `MATCHES.status == "delivered"` met datum uit `MATCHES._created`
- soms bestaat ook `MATCHES.delivered`; gebruik dit als extra geleverd-datumsignaal
- `MATCHES.rating` kan waarden zoals `offered` en `delivered` bevatten, maar is minder geschikt als primaire datumbron

Voor periodevragen zoals 2026:

- aangeboden in 2026 = `status_offered` binnen 2026 of fallback `status == "offered"` met `_created` binnen 2026
- geleverd in 2026 = `status_delivered` of `delivered` binnen 2026 of fallback `status == "delivered"` met `_created` binnen 2026

### 0.5 Dossier tellen versus matchregels tellen

Een leverancier kan meerdere `MATCHES` records hebben voor dezelfde zoekende organisatie of hetzelfde traject. Voor "dossiers" moet de agent waar mogelijk unieke dossiers tellen.

Aanbevolen route:

1. Neem `MATCHES` als gebeurtenislaag.
2. Filter leverancier: `supplier = DOCUMENT(m._to)`, `supplier.type == "supplier"` en bij actuele NKC-overzichten een `SUPPLIERS` edge vanaf `space/nkc`.
3. Zoekende partij/klantcontext: `customer = DOCUMENT(m._from)`.
4. Bepaal servicecategorie uit `customer.customer_type` of `customer.customer_typ`.
5. Koppel naar dossier via `DOSSIERS`: `FOR de IN DOSSIERS FILTER de._from == m._from`.
6. Dossierdocument: `d = DOCUMENT(de._to)`.
7. Tel unieke `d._id` per leverancier en categorie, niet alleen matchrecords, als de vraag het woord "dossiers" gebruikt.

Als deze join meerdere dossiers voor dezelfde organisatie oplevert, moet de agent dit als beperking noemen. Zonder expliciete dossier-id in `MATCHES` is dit de best beschikbare route.

### 0.6 AQL-recept voor de vraag "alle leveranciers ... in 2026"

Gebruik bij voorkeur deze vorm als uitgangspunt:

```aql
LET start = DATE_TIMESTAMP("2026-01-01T00:00:00.000Z")
LET end = DATE_TIMESTAMP("2027-01-01T00:00:00.000Z")

FOR m IN MATCHES
  LET supplier = DOCUMENT(m._to)
  FILTER supplier != null
  FILTER supplier.type == "supplier"
  LET isNkcSupplier = LENGTH(
    FOR supplierEdge IN SUPPLIERS
      FILTER supplierEdge._from == "space/nkc" AND supplierEdge._to == supplier._id
      LIMIT 1
      RETURN 1
  ) > 0
  FILTER isNkcSupplier

  LET customer = DOCUMENT(m._from)
  FILTER customer != null
  LET customerTypeRaw = FIRST(
    FOR value IN [customer.customer_type, customer.customer_typ]
      FILTER value != null AND value != ""
      RETURN value
  )
  LET customerType = LOWER(TO_STRING(customerTypeRaw))
  FILTER customerType IN ["nkc", "own"]

  LET offeredTs = IS_NUMBER(m.status_offered)
    ? m.status_offered
    : (IS_STRING(m.status_offered) AND LENGTH(TRIM(m.status_offered)) > 0 ? DATE_TIMESTAMP(m.status_offered) : null)
  LET deliveredRaw = HAS(m, "status_delivered") ? m.status_delivered : m.delivered
  LET deliveredTs = IS_NUMBER(deliveredRaw)
    ? deliveredRaw
    : (IS_STRING(deliveredRaw) AND LENGTH(TRIM(deliveredRaw)) > 0 ? DATE_TIMESTAMP(deliveredRaw) : null)
  LET createdTs = IS_NUMBER(m._created)
    ? m._created
    : (IS_STRING(m._created) AND LENGTH(TRIM(m._created)) > 0 ? DATE_TIMESTAMP(m._created) : null)

  LET isOffered2026 =
    (offeredTs != null AND offeredTs >= start AND offeredTs < end)
    OR (m.status == "offered" AND createdTs != null AND createdTs >= start AND createdTs < end)

  LET isDelivered2026 =
    (deliveredTs != null AND deliveredTs >= start AND deliveredTs < end)
    OR (m.status == "delivered" AND createdTs != null AND createdTs >= start AND createdTs < end)

  FILTER isOffered2026 OR isDelivered2026

  FOR de IN DOSSIERS
    FILTER de._from == m._from
    LET d = DOCUMENT(de._to)
    FILTER d != null

    LET supplierName = FIRST(
      FOR value IN [supplier.name, supplier.full_name]
        FILTER value != null AND value != ""
        RETURN TO_STRING(value)
    )

    COLLECT supplierId = supplier._id,
            leverancier = supplierName
      INTO rows = {
        dossierId: d._id,
        customerType,
        isOffered2026,
        isDelivered2026
      }

    LET offeredShortlistDossiers = UNIQUE(
      rows[* FILTER CURRENT.isOffered2026 AND CURRENT.customerType == "nkc" RETURN CURRENT.dossierId]
    )
    LET deliveredShortlistDossiers = UNIQUE(
      rows[* FILTER CURRENT.isDelivered2026 AND CURRENT.customerType == "nkc" RETURN CURRENT.dossierId]
    )
    LET offeredLonglistDossiers = UNIQUE(
      rows[* FILTER CURRENT.isOffered2026 AND CURRENT.customerType == "own" RETURN CURRENT.dossierId]
    )

    FILTER LENGTH(offeredShortlistDossiers) > 0
       OR LENGTH(deliveredShortlistDossiers) > 0
       OR LENGTH(offeredLonglistDossiers) > 0

    SORT LENGTH(deliveredShortlistDossiers) DESC,
         LENGTH(offeredShortlistDossiers) DESC,
         LENGTH(offeredLonglistDossiers) DESC,
         leverancier ASC

    RETURN {
      leverancier,
      supplierId,
      aangeboden_shortlist_dossiers_2026: LENGTH(offeredShortlistDossiers),
      geleverde_shortlist_dossiers_2026: LENGTH(deliveredShortlistDossiers),
      aangeboden_longlist_dossiers_2026: LENGTH(offeredLonglistDossiers)
    }
```

### 0.7 Verplichte limitations bij dit type overzicht

Bij deze vraag moet de agent minimaal benoemen:

- Shortlist service is `organisation.customer_type/customer_typ == "nkc"` bij de zoekende organisatie.
- Longlist service is `organisation.customer_type/customer_typ == "own"` bij de zoekende organisatie.
- `MATCHES` heeft geen direct dossier-id; koppeling naar dossiers loopt via zoekende organisatie (`MATCHES._from -> DOSSIERS._from -> dossier`).
- `MATCHES.result` is niet het primaire shortlist/longlist-signaal voor deze vraag.
- Leverancierlabels moeten uit `supplier.name` komen; toon geen `_key`, numeriek id of `organisation/...` als naam.
- Aantallen zijn unieke dossiers per leverancier per categorie, niet per se unieke leverancierscontacten of facturabele conversies.

---

## 1. Bevestigde CLICKS-definities: profielclicks en lijstweergaves

Deze businessregel is handmatig bevestigd door NKC en moet zwaarder wegen dan automatisch afgeleide profilerhypotheses over views/clicks.

### 1.1 Interpretatie van `CLICKS.type`

Gebruik deze definities:

| `CLICKS.type` | Businessbetekenis | Voorkeurslabel in dashboards |
|---|---|---|
| `profile` | Clicks van bezoekers op het profiel van de leverancier | Profielclicks |
| `display` | Aantal keer dat een leverancier wordt weergegeven in overzichtslijsten op NederlandsKenniscentrum.nl | Lijstweergaves / views |

Belangrijk:

- `CLICKS.type == "profile"` betekent niet "profielweergave"; het zijn clicks naar/op het leveranciersprofiel.
- `CLICKS.type == "display"` is de lijstweergave/view-metric: hoe vaak een leverancier in overzichtslijsten is getoond.
- Voor vragen naar "views", "lijstweergaves", "weergaven in lijsten" of "vertoningen" gebruik `CLICKS.type == "display"`.
- Voor vragen naar "profielclicks", "clicks op profiel" of "doorkliks naar leverancierprofiel" gebruik `CLICKS.type == "profile"`.
- Voor zichtbare leverancierlabels altijd de leverancierdocumentnaam gebruiken (`supplier.name` / `organisation.name`) en geen technische ids tonen.
- Voor directie-overzichten zijn unieke bezoekers voorlopig de primaire metric voor views/clicks. Tel dus standaard `COUNT_DISTINCT(CLICKS._from)` waar `_from` een `visitors/...` id is, en toon ruwe eventcounts alleen als expliciet gevraagd wordt.
- Gebruik voorkeurslabels `Unieke lijstweergaves` en `Unieke profielclicks` wanneer deze dedupe op bezoekers is toegepast.

### 1.2 Aanbevolen route

Voor leveranciersinteractie:

1. Start bij `CLICKS`.
2. Filter op `CLICKS.type` volgens bovenstaande mapping.
3. Gebruik het leverancierdocument aan de doelkant (`CLICKS._to`) wanneer dit een `organisation` met `type == "supplier"` is.
4. Tel standaard unieke bezoekers op `CLICKS._from` wanneer `_from` een `visitors/...` id is.
5. Tel events op `CLICKS._id` alleen als de vraag expliciet om ruwe events, totaalvertoningen of alle clicks vraagt.
6. Gebruik datumfilters op `CLICKS.date` of fallback `CLICKS._created`, afhankelijk van welke datumvelden aanwezig/gevuld zijn.

Verplichte beperking wanneer relevant:

- Een `display` is een lijstvertoning/view, geen click.
- Een `profile` is een profielclick, geen lijstvertoning.

---

## 2. Huidige situatie en gewenste situatie in aanvragersdossier

Deze businessregel is handmatig bevestigd door NKC en moet zwaarder wegen dan algemene interpretaties van `current`, `new`, statusvelden of matchresultaten.

### 2.1 Wat de gebruiker bedoelt

Bij vragen zoals:

- "huidige situatie en gewenste situatie"
- "toon de huidige en gewenste situatie van een aanvrager"
- "wat staat er in het dossier over de huidige situatie"
- "wat wil de aanvrager bereiken"
- "dossierinhoud van de aanvrager"

moet de agent dit interpreteren als inhoudelijke tekst/inhoud uit het dossier van de softwarezoekende partij of aanvrager.

### 2.2 Bevestigde velden

Gebruik hiervoor primair de documentcollectie `dossier`:

| Businessbegrip | Voorkeursveld | Betekenis |
|---|---|---|
| Huidige situatie | `dossier.situation.current` | De huidige/as-is situatie van de aanvrager in het dossier |
| Gewenste situatie | `dossier.situation.new` | De gewenste/to-be of nieuwe situatie van de aanvrager in het dossier |

Belangrijk:

- `dossier.situation.current` is niet hetzelfde als `MATCHES.status == "current"`. In `MATCHES` betekent `current` "huidige leverancier"; in `dossier.situation.current` betekent het "huidige situatie van de aanvrager".
- `dossier.situation.new` betekent de gewenste/nieuwe situatie en is niet hetzelfde als `customer_type == "new"` of een nieuwe leadstatus.
- Als de vraag "gewenste situatie" zegt, gebruik niet automatisch `requirements[]`; begin bij `dossier.situation.new`.
- Als de vraag "huidige situatie" zegt, gebruik niet automatisch `dossier.current` of matchstatus; begin bij `dossier.situation.current`.

### 2.3 Aanvrager koppelen

De aanvrager/softwarezoekende organisatie koppel je via `DOSSIERS`:

```aql
FOR d IN dossier
  FOR applicant IN INBOUND d DOSSIERS
    RETURN { dossier: d, aanvrager: applicant }
```

Gebruik voor de zichtbare naam van de aanvrager bij voorkeur `applicant.name`, en toon technische ids alleen als noodfallback.

### 2.4 Fallbacks

Alleen als `dossier.situation.current` of `dossier.situation.new` ontbreekt, mag de agent aanvullende dossierinhoud gebruiken als context:

- `dossier.description`
- `dossier.profile.description`
- `dossier.reason[]`
- `dossier.requirements[]`
- `dossier.scope.*`

Noem dan expliciet in limitations dat een fallback is gebruikt.

### 2.5 Actieve selectie versus historisch dossieroverzicht

Als de vraag om een actuele/open/lopende "selectie" vraagt, toon dan niet zomaar alle dossiers met `dossier.situation.current/new`.

Gebruik dan aanvullende matchlogica:

- Koppel dossier -> aanvrager via `INBOUND d DOSSIERS`.
- Kijk naar `MATCHES` vanaf de aanvrager (`MATCHES._from == applicant._id`).
- Sluit een dossier uit als er al een `MATCHES.result == "won"` bestaat; dat betekent dat er een gewonnen leverancier/beslissing is en de selectie niet meer open is.
- Sluit een dossier ook uit als er matchsignalen zijn, maar uitsluitend terminale signalen overblijven zoals `result == "lost"` of `status IN ["dismissed", "ignored"]`.
- Neem deze uitsluiting niet over wanneer de gebruiker expliciet om alle/historische/gewonnen/verloren dossiers vraagt.

Voorbeeld: een aanvrager zoals KBO Limburg met leveranciers op gewonnen/verloren hoort niet mee te komen in een actuele selectie-output, ook al heeft het dossier wel `situation.current` en `situation.new`.

### 2.6 AQL-recept

Gebruik bij voorkeur deze vorm als uitgangspunt:

```aql
WITH organisation

FOR d IN dossier
  LET huidigeSituatie = d.situation.current
  LET gewensteSituatie = d.situation.new
  FILTER (huidigeSituatie != null AND TRIM(TO_STRING(huidigeSituatie)) != "")
     OR (gewensteSituatie != null AND TRIM(TO_STRING(gewensteSituatie)) != "")

  LET aanvragers = (
    FOR applicant IN INBOUND d DOSSIERS
      LET applicantName = FIRST(
        FOR value IN [applicant.name, applicant.full_name, applicant.title]
          FILTER value != null AND TRIM(TO_STRING(value)) != ""
          RETURN TO_STRING(value)
      )
      RETURN { id: applicant._id, naam: applicantName }
  )
  LET aanvrager = FIRST(aanvragers)
  LET dossierLabel = FIRST(
    FOR value IN [d.number, d._key]
      FILTER value != null AND TRIM(TO_STRING(value)) != ""
      RETURN TO_STRING(value)
  )

  SORT d.date DESC
  LIMIT 100
  RETURN {
    dossier: dossierLabel,
    aanvrager: aanvrager != null ? aanvrager.naam : null,
    huidige_situatie: huidigeSituatie,
    gewenste_situatie: gewensteSituatie,
    software: d.software,
    datum: d.date
  }
```

---

## 3. Klantervaringsgesprek is servicefeedback, geen trajectinhoud

Deze businessregel is handmatig bevestigd door NKC en moet zwaarder wegen dan automatisch afgeleide interpretaties uit tekstvelden zoals `CONSULTANTS.note`, `activity.title`, `activity.text`, `status.title` of vergelijkbare velden.

### 3.1 Betekenis

Termen zoals:

- `Klantervaringsgesprek`
- `Klantervaringsgesprek uitvoeren`
- `Gebruikerservaring`
- duidelijke typfoutvarianten zoals `Klantervaringsgepsrek`

betekenen feedback over hoe de klant de dienstverlening van NKC heeft ervaren.

### 3.2 Wat de agent hier niet uit mag concluderen

Gebruik een klantervaringsgesprek niet als bewijs voor:

- inhoudelijke ERP-/softwaretrajectkennis;
- branchekennis over waar een selectie- of implementatietraject vastloopt;
- vergelijkbare cases op basis van trajectinhoud;
- pijnpunten, requirements of huidige/gewenste situatie van de aanvrager.

Een klantervaringsgesprek gaat over de NKC-dienstverlening, niet over het inhoudelijke traject zelf.

### 3.3 Formuleringsregel

Als zo'n signaal relevant is, formuleer voorzichtig:

- Wel: "We hebben rond [organisatie] eerder klantfeedback ontvangen op onze dienstverlening."
- Wel: "Er is een klantervaringsgesprek geregistreerd; dat zegt iets over de ervaren NKC-dienstverlening."
- Niet: "We hebben praktijkervaring met dit traject opgebouwd."
- Niet: "Dit helpt ons te herkennen waar dit soort trajecten vastlopen."

### 3.4 Waarvoor het wel gebruikt mag worden

Klantervaringsgesprekken mogen wel worden gebruikt als social proof of bewijslast dat NKC vergelijkbare organisaties of concurrenten goed heeft kunnen helpen, mits de data dat letterlijk ondersteunt.

Toegestaan:

- een echte quote of korte klantfeedback uit het klantervaringsgesprek tonen;
- intern benoemen dat NKC een vergelijkbare organisatie eerder heeft geholpen;
- in commerciële concepttekst zeggen dat er positieve ervaring/feedback is van een vergelijkbare organisatie;
- de quote gebruiken als bewijs van ervaren NKC-dienstverlening, niet als bewijs van inhoudelijke trajectkennis.

Voor externe mails of rapportages:

- verzin nooit quotes;
- gebruik alleen tekst die letterlijk in de data staat of duidelijk als samenvatting is gemarkeerd;
- wees voorzichtig met namen van concurrenten en klantnamen; toon bij twijfel een concept met bron/waarschuwing in plaats van automatisch te claimen dat het extern bruikbaar is;
- claim niet dat een concurrent inhoudelijk hetzelfde traject had, tenzij dossierinhoud dat apart bevestigt.

Voor inhoudelijke trajectcontext moet de agent aparte dossierbronnen gebruiken, zoals:

- `dossier.situation.current`
- `dossier.situation.new`
- `dossier.description`
- `dossier.profile.description`
- `dossier.reason[]`
- `dossier.requirements[]`
- concrete activiteit- of matchnotities die inhoudelijk over het traject gaan
