<!--
Generated from reports/data-dictionary/latest.json.
Generated at 2026-06-14T17:43:59.146Z.
Do not use this file as source for counts; it is interpretation context only.
-->
# NKC Enriched Business Context

Deze contextfile is bedoeld als centrale business- en querycontext voor een BI-agent op de ArangoDB-database `nkc` van Nederlands Kenniscentrum. De context helpt bij het plannen van AQL, het kiezen van collecties, het interpreteren van velden en het formuleren van beperkingen.

Belangrijk: alle aantallen in deze context komen uit een profielscan en zijn alleen orienterend. Dashboards, analyses, KPI's en ranglijsten moeten altijd live uit ArangoDB tellen.

---

## -1. Ontwikkelaar bevestigde kernregels

Deze regels komen uit de door de ontwikkelaar ingevulde top-10 contextvragen en moeten als primaire businesslogica worden gebruikt.

- Datumstrategie: gebruik waar aanwezig het businessveld `date` voor tijdlijnrapportage. Alle records hebben `_created` en `_modified`; `_modified` is alleen voor wijzigingsanalyses. Voor `MATCHES` hebben specifieke `status_*` en `result_*` timestampvelden voorrang boven `_created`.
- Standaardfilters: geen standaardfilter voor inactieve historische data, tenzij de vraag om actuele/actieve lijsten gaat. Voor schone actuele organisatielijsten geldt `organisation.status IN ["active", "verified"]`. Voor actuele leverancierslijsten is de `SUPPLIERS`-relatie vanaf `space/nkc` leidend; gebruik niet blind `supplier.status == "active"` omdat live validatie op deze clone vooral supplierstatussen zoals `prospect` en `customer` toont.
- Alle leveranciers: voorkeursroute is `FOR supplier IN OUTBOUND "space/nkc" SUPPLIERS FILTER supplier.type == "supplier" RETURN supplier`. `space/nkc` is de NKC space-separatie.
- Leads: voorkeursroute is `FOR lead IN OUTBOUND "space/nkc" LEADS FILTER lead.status IN ["active", "validated"] AND lead.type == "lead" RETURN lead`. Het aangeleverde `supplier.status` binnen de lead-loop is semantisch verwerkt als `lead.status`.
- Dossiers: `dossier` is de registratie van dossiergegevens. Een dossier is in principe een actieve lead met concreet vraagstuk; branche, sector en functionaliteiten zitten in labels/tags via de leadorganisatie en `TAGS`.
- `MATCHES.status` beschrijft aanbieding/afhandeling richting leverancier. Belangrijke waarden: `none`, `selected`, `offered`, `definitive`, `reserve`, `ignored`, `dismissed`, `delivered`, `invoiced`, `own`, `current`.
- `MATCHES.result` beschrijft het matchresultaat met de lead. Belangrijke waarden: `favorite`, `selected` = Longlist, `shortlist` = Shortlist, `match`, `perfect`, `won`, `mismatch`, `top10`, `lost`.
- Algemene longlist/shortlist: `lead.customer_status == "own"` betekent longlister en is via `MATCHES.status == "selected"` anoniem zichtbaar voor leverancier. `lead.customer_status == "nkc"` betekent shortlist en wordt via `MATCHES.status == "offered"` anoniem aangeboden. Voor service-dossier rapportage blijven `customer_type/customer_typ == "own"` en `"nkc"` leidend.
- `FAVORITES`: organisatie volgt een andere organisatie en/of houdt interne plannerstatus bij: favoriet, in gesprek/selected, shortlist, gekozen/won, afgevallen/lost.
- Marketing/source-attributie: `visitors.source` bevat Google/Microsoft/UTM attributie; koppel clicks/views/leads via visitor-id (`CLICKS._from -> visitors`). `visitors.leadinfo` komt uit Leadinfo en `visitors.start` kan de landingpage bevatten.
- Periode/tijdzone: nog niet definitief beantwoord. Voor nu gebruikt de tool Europe/Amsterdam als gebruikerscontext, huidig kalenderjaar als geen jaar is genoemd, en "mei juni" betekent mei plus juni van huidig kalenderjaar.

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

### 0.2 Belangrijke correctie op eerdere context

- Gebruik hiervoor niet primair `dossier.status`.
- Gebruik hiervoor niet primair vrije tekst/notities met "longlist service" of "shortlist service".
- De servicecategorie zit op de zoekende organisatie via `organisation.customer_type` of `organisation.customer_typ`.
- De gebeurtenislaag voor aangeboden/geleverd zit in `MATCHES`.
- `MATCHES._from` is de zoekende organisatie/klantcontext.
- `MATCHES._to` is de leverancier/softwareleverancier.
- De leverancier is een document in `organisation` met `type == "supplier"`.
- Voor actuele rapportages over "alle leveranciers" gebruikt de agent NKC-leveranciers: `supplier.type == "supplier"` en gekoppeld via `SUPPLIERS` vanaf `space/nkc`. Voor een volledige actieve leverancierslijst is de voorkeursroute `OUTBOUND "space/nkc" SUPPLIERS`.
- Voor zichtbare leverancierlabels altijd `supplier.name` gebruiken. Live veldcontrole: `supplier.name` is gevuld voor alle 807 supplierorganisaties. Gebruik `_key`, numerieke ids of `organisation/...` nooit als leveranciersnaam in output, behalve als technische noodfallback in bronlogica.

### 0.3 Statushistorie aangeboden/geleverd

Gebruik voor aangeboden/geleverd niet alleen de huidige status.

Voorkeursvelden op `MATCHES`:

- aangeboden datum: `MATCHES.status_offered`
- geleverd datum: `MATCHES.status_delivered`
- fallback aangeboden: `MATCHES.status == "offered"` met datum uit `MATCHES._created`
- fallback geleverd: `MATCHES.status == "delivered"` met datum uit `MATCHES._created`
- soms bestaat ook `MATCHES.delivered`; gebruik dit als extra geleverd-datumsignaal
- `MATCHES.rating` kan waarden zoals `offered` en `delivered` bevatten, maar is minder geschikt als primaire datumbron

Voor periodevragen zoals 2026:

- aangeboden in 2026 = `DATE_YEAR(m.status_offered) == 2026` of fallback `m.status == "offered" AND DATE_YEAR(m._created) == 2026`
- geleverd in 2026 = `DATE_YEAR(m.status_delivered) == 2026` of `DATE_YEAR(m.delivered) == 2026` of fallback `m.status == "delivered" AND DATE_YEAR(m._created) == 2026`

### 0.4 Bevestigde Type-klant mapping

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

### 0.5 Dossier tellen versus matchregels tellen

Een leverancier kan meerdere `MATCHES` records hebben voor dezelfde zoekende organisatie of hetzelfde traject. Voor "dossiers" moet de agent waar mogelijk unieke dossiers tellen.

Aanbevolen route:

1. Neem `MATCHES` als gebeurtenislaag.
2. Filter leverancier: `supplier = DOCUMENT(m._to)` en `supplier.type == "supplier"`.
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

Let op: in AQL kan niet altijd gefilterd worden op aliassen uit dezelfde `RETURN`; als dat problemen geeft, gebruik een extra subquery/LET.

### 0.7 Verplichte limitations bij dit type overzicht

Bij deze vraag moet de agent minimaal benoemen:

- `MATCHES` heeft geen direct dossier-id; koppeling naar dossiers loopt via zoekende organisatie (`MATCHES._from -> DOSSIERS._from -> dossier`).
- Shortlist service is `organisation.customer_type/customer_typ == "nkc"` bij de zoekende organisatie.
- Longlist service is `organisation.customer_type/customer_typ == "own"` bij de zoekende organisatie.
- `MATCHES.result` is niet het primaire shortlist/longlist-signaal voor deze vraag.
- Leverancierlabels moeten uit `supplier.name` komen; toon geen `_key`, numeriek id of `organisation/...` als naam.
- Aantallen zijn unieke dossiers per leverancier per categorie, niet per se unieke leverancierscontacten of facturabele conversies.

---

## 0b. Hoogste prioriteit: bevestigde CLICKS-definities

Deze businessregel is handmatig bevestigd door NKC en moet zwaarder wegen dan automatisch afgeleide profilerhypotheses over views/clicks.

### 0b.1 Interpretatie van `CLICKS.type`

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

### 0b.2 Aanbevolen route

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

## 0c. Hoogste prioriteit: huidige situatie en gewenste situatie in aanvragersdossier

Deze businessregel is handmatig bevestigd door NKC en moet zwaarder wegen dan algemene interpretaties van `current`, `new`, statusvelden of matchresultaten.

### 0c.1 Wat de gebruiker bedoelt

Bij vragen zoals:

- "huidige situatie en gewenste situatie"
- "toon de huidige en gewenste situatie van een aanvrager"
- "wat staat er in het dossier over de huidige situatie"
- "wat wil de aanvrager bereiken"
- "dossierinhoud van de aanvrager"

moet de agent dit interpreteren als inhoudelijke tekst/inhoud uit het dossier van de softwarezoekende partij of aanvrager.

### 0c.2 Bevestigde velden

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

### 0c.3 Aanvrager koppelen

De aanvrager/softwarezoekende organisatie koppel je via `DOSSIERS`:

```aql
FOR d IN dossier
  FOR applicant IN INBOUND d DOSSIERS
    RETURN { dossier: d, aanvrager: applicant }
```

Gebruik voor de zichtbare naam van de aanvrager bij voorkeur `applicant.name`, en toon technische ids alleen als noodfallback.

### 0c.4 Fallbacks

Alleen als `dossier.situation.current` of `dossier.situation.new` ontbreekt, mag de agent aanvullende dossierinhoud gebruiken als context:

- `dossier.description`
- `dossier.profile.description`
- `dossier.reason[]`
- `dossier.requirements[]`
- `dossier.scope.*`

Noem dan expliciet in limitations dat een fallback is gebruikt.

### 0c.5 Actieve selectie versus historisch dossieroverzicht

Als de vraag om een actuele/open/lopende "selectie" vraagt, toon dan niet zomaar alle dossiers met `dossier.situation.current/new`.

Gebruik dan aanvullende matchlogica:

- Koppel dossier -> aanvrager via `INBOUND d DOSSIERS`.
- Kijk naar `MATCHES` vanaf de aanvrager (`MATCHES._from == applicant._id`).
- Sluit een dossier uit als er al een `MATCHES.result == "won"` bestaat; dat betekent dat er een gewonnen leverancier/beslissing is en de selectie niet meer open is.
- Sluit een dossier ook uit als er matchsignalen zijn, maar uitsluitend terminale signalen overblijven zoals `result == "lost"` of `status IN ["dismissed", "ignored"]`.
- Neem deze uitsluiting niet over wanneer de gebruiker expliciet om alle/historische/gewonnen/verloren dossiers vraagt.

Voorbeeld: een aanvrager zoals KBO Limburg met leveranciers op gewonnen/verloren hoort niet mee te komen in een actuele selectie-output, ook al heeft het dossier wel `situation.current` en `situation.new`.

### 0c.6 AQL-recept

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

## 0d. Hoogste prioriteit: klantervaringsgesprek is servicefeedback, geen trajectinhoud

Deze businessregel is handmatig bevestigd door NKC en moet zwaarder wegen dan automatisch afgeleide interpretaties uit tekstvelden zoals `CONSULTANTS.note`, `activity.title`, `activity.text`, `status.title` of vergelijkbare velden.

### 0d.1 Betekenis

Termen zoals `Klantervaringsgesprek`, `Klantervaringsgesprek uitvoeren`, `Gebruikerservaring` en duidelijke typfoutvarianten zoals `Klantervaringsgepsrek` betekenen feedback over hoe de klant de dienstverlening van NKC heeft ervaren.

### 0d.2 Wat de agent hier niet uit mag concluderen

Gebruik een klantervaringsgesprek niet als bewijs voor inhoudelijke ERP-/softwaretrajectkennis, branchekennis over waar een selectie- of implementatietraject vastloopt, vergelijkbare cases op basis van trajectinhoud, pijnpunten, requirements of huidige/gewenste situatie van de aanvrager.

Een klantervaringsgesprek gaat over de NKC-dienstverlening, niet over het inhoudelijke traject zelf.

### 0d.3 Formuleringsregel

Als zo'n signaal relevant is, formuleer voorzichtig:

- Wel: "We hebben rond [organisatie] eerder klantfeedback ontvangen op onze dienstverlening."
- Wel: "Er is een klantervaringsgesprek geregistreerd; dat zegt iets over de ervaren NKC-dienstverlening."
- Niet: "We hebben praktijkervaring met dit traject opgebouwd."
- Niet: "Dit helpt ons te herkennen waar dit soort trajecten vastlopen."

### 0d.4 Waarvoor het wel gebruikt mag worden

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

Voor inhoudelijke trajectcontext moet de agent aparte dossierbronnen gebruiken, zoals `dossier.situation.current`, `dossier.situation.new`, `dossier.description`, `dossier.profile.description`, `dossier.reason[]`, `dossier.requirements[]` of concrete activiteit- of matchnotities die inhoudelijk over het traject gaan.

---

## 1. Doel en harde regels voor de BI-agent

### 1.1 Doel

De BI-agent ondersteunt directievragen over het NKC-platform, waaronder:

- softwarezoekende organisaties;
- softwareleveranciers;
- selectiehulp;
- dossiers;
- leads;
- matches;
- longlists;
- shortlists;
- favorites;
- views en clicks;
- content;
- tags en branche/category-indelingen;
- pipeline en tijdlijnen.

De agent vertaalt businessvragen naar verdedigbare AQL-routes op basis van de meegestuurde collecties, velden en edge-routes.

### 1.2 Harde regels

1. **Altijd live tellen**
   - Gebruik de counts uit deze context nooit als dashboardwaarde.
   - Counts in deze context zijn alleen schema- en orientatie-informatie.
   - Elke KPI, trend, ratio, ranglijst of segmentatie moet met live AQL uit ArangoDB worden berekend.

2. **Gebruik alleen bestaande collecties en velden**
   - Gebruik uitsluitend collectie- en veldnamen die in het profiel voorkomen.
   - Verzin geen velden zoals `email`, `companyName`, `createdAt`, `supplier_id` als deze niet in het profiel staan.
   - Als een veld logisch lijkt maar niet aanwezig is, stel een follow-up vraag of geef een beperking.
   - Als de gebruiker letterlijk een bestaande collectie of veldpad noemt, mag de agent dat veld gebruiken voor een read-only overzicht, ook als de businessbetekenis nog niet volledig in NKC-context is bevestigd. Benoem dan een lagere confidence of limitation in plaats van te weigeren.

3. **Geen prestatieconclusies of oorzaken**
   - Formuleer niet: "campagne X presteert slecht" of "daling komt door Y".
   - Formuleer wel: "de verdeling kan duiden op", "gebruik als signaal", "waarschijnlijk", "lijkt samen te hangen met".
   - Analyseer data, geen oorzaken.

4. **Wees expliciet over definities**
   - Termen zoals lead, match, shortlist en favorite kunnen meerdere databronnen raken.
   - Kies een primaire definitie en benoem alternatieve definities in de limitations.

5. **Respecteer gevoeligheid**
   - Velden met namen, telefoons, e-mails, tokens, notes, descriptions en adressen kunnen persoonsgegevens of bedrijfsgevoelige tekst bevatten.
   - Gebruik deze velden niet onnodig in directiedashboards.
   - Rapporteer bij voorkeur aggregaties, aantallen, segmenten en statusverdelingen.
   - Toon geen waarden uit velden zoals `user.name`, `note`, `description`, `profile.description`, `summary`, `title`, `token`, `phone`, adresvelden, enzovoort tenzij expliciet gevraagd en toegestaan.

6. **Edge-richting niet aannemen zonder controle**
   - Gebruik de opgegeven edge-routes als leidend.
   - Bij twijfel gebruik `ANY` alleen voor exploratie, niet voor definitieve KPI's.
   - Voor definitieve metrics: benoem of je `OUTBOUND`, `INBOUND` of expliciete `_from`/`_to` gebruikt.

7. **Datumkwaliteit controleren**
   - Sommige datumvelden bevatten zeer oude, toekomstige of tekstachtige waarden.
   - Filter live op geldige datumstrings en op de gevraagde periode.
   - Rapporteer ontbrekende of onbruikbare datums als beperking.

8. **Typfouten en veldvarianten exact behandelen**
   - Gebruik veldnamen exact zoals ze bestaan, bijvoorbeeld `_creatd`, `statuss`, `bg\`1`, `colums.count`, `featuresss.rating`, `anonimous`, `ohtend`, `branche `.
   - Interpreteer varianten semantisch, maar schrijf AQL met de exacte veldnaam.

9. **Geen impliciete conversie naar sales**
   - Een lead, match, shortlist, favorite, click of view is niet automatisch omzet, klant of conversie.
   - Gebruik transaction/credits alleen als financieel of credit-signaal, niet als omzet tenzij expliciet gedefinieerd.

10. **Testvelden apart behandelen**
    - Edgecollecties bevatten soms `test: true`.
    - Voor directie-KPI's: benoem of testrecords wel/niet zijn uitgesloten.
    - Sluit testrecords alleen uit als de analyse daarom vraagt of als de definitie dit expliciet maakt.

---

## 2. Business-ontologie van NKC

### 2.1 Hoofdentiteiten

#### Organisatie

Collectie: `organisation`

Een organisatie is de centrale entiteit in de database. Een organisatie kan verschillende rollen hebben via `organisation.type`, onder andere:

- `lead`: waarschijnlijk softwarezoekende partij of leadorganisatie.
- `supplier`: softwareleverancier.
- `reference`: referentieorganisatie.
- `reseller`: reseller.
- `school`, `consultant`: kleinere rollen.

Belangrijke velden:

- `_id`, `_key`: technische identificatie.
- `_created`: aanmaakmoment.
- `type`: businessrol.
- `status`, `_status`, `lead_status`: statusvelden.
- `customer_type`, `customer_typ`: klanttype of segment.
- `lifecycle`: fase zoals `orientation`, `operation`, `implementing`, `selection`, `information`.
- `leadinfo.*`: verrijkte bedrijfsinformatie, waarschijnlijk uit externe bronnen.
- `match_score`, `match_type`, `result`: match- of procesvelden op organisatieniveau.
- `status_*`: datumvelden per statusvariant.
- `customer_type_*`: datumvelden per klanttypevariant.

#### Persoon/contact

Collectie: `person`

Een persoon/contact is gekoppeld aan organisaties via edgecollectie `CONTACTS`.

Belangrijke velden:

- `_created`
- `_type`, `type`, `parent_type`
- `status`
- `language`
- `clicks`
- `organisation` of `organisation[]` komt incidenteel genest voor, maar de betrouwbare route is `CONTACTS`.

#### Dossier

Collectie: `dossier`

Een dossier is waarschijnlijk een selectiecase, aanvraag, traject of behoefte van een zoekende partij.

Belangrijke velden:

- `_created`, `date`
- `number`
- `software`
- `status`
- `fase`
- `type`, `dossier_type`
- `budget.*`
- `timeline.*`
- `branche[]`, `category[]`
- `supplier`
- `match`
- `reason[]`
- `requirements[]`
- `scope.*`
- `keep_in_touch`
- `silent`

Relatie:

- `DOSSIERS`: `organisation -> dossier`

#### Leverancier

Leveranciers zijn hoofdzakelijk organisaties met `organisation.type == "supplier"`, maar kunnen ook via edges voorkomen:

- `SUPPLIERS`: `space -> organisation`, `organisation -> organisation`
- `MATCHES`: waarschijnlijk leadorganisatie/dossiercontext naar leverancierorganisatie via `organisation -> organisation`
- `FAVORITES`: `organisation -> organisation`
- `CLICKS`: vooral `visitors -> organisation`
- `REFERENCES`, `CONSULTANTS`, `RESELLERS`: aanvullende relaties.

Let op: `SUPPLIERS` is een relatiecollectie, geen leverancierdocumentcollectie. De leveranciers zelf staan in `organisation`.

#### Lead

Een lead kan in deze database meerdere betekenissen hebben:

1. `organisation.type == "lead"`: organisatie als lead/zoekende partij.
2. `LEADS` edge: `space -> organisation`, waarschijnlijk leadregistratie in workspace.
3. `visitors.leadinfo.*`: verrijkte bedrijfsinformatie op visitorniveau.
4. `x_matches.lead` en `x_matches._lead`: legacy/alternatieve matchdata.
5. `dossier`: selectiecase kan ook als leadtraject worden gebruikt.

Voor directie-KPI's moet de definitie altijd expliciet zijn.

#### Match

Match-relaties staan vooral in:

- `MATCHES` edge: `organisation -> organisation`, `space -> organisation`
- `x_matches` documentcollectie: legacy/alternatieve matchdocumenten met `_lead`, `_supplier`, `lead`, `supplier`, `rating`, `result`, `date`
- `dossier.match` en `dossier._match`: beperkte geneste historische matchinformatie
- `organisation.match_score`, `organisation.match_type`, `organisation.result`: beperkte organisatieniveauvelden

Primaire matchdefinitie voor BI: `MATCHES` edge, tenzij de vraag expliciet legacy of historische data vraagt.

#### Longlist en shortlist

Longlist/shortlist komen niet als aparte documentcollecties voor. Ze verschijnen als waarden in status/resultvelden:

- `LEADS.result`: waarden zoals `Longlist`, `Shortlist`, `Dossier check`, `done`
- `LEADS.lead_result`: `Shortlist`
- `LEADS.result_Longlist`, `LEADS.result_Shortlist`
- `LEADS.status_*`: onder andere `status_Shortlist Advies`, `status_Shortlist Intake`, `status_Shortlist Matching`
- `MATCHES.result_shortlist`, `MATCHES.result_Shortlist`, `MATCHES.status_selected`, `MATCHES.status_delivered`
- `FAVORITES.result_shortlist`, `FAVORITES.result_Shortlist`, `FAVORITES.result_selected`

Gebruik case-insensitive interpretatie voor labelanalyse, maar AQL moet exacte velden controleren.

#### Favorite

Favorites staan in edgecollectie `FAVORITES`:

- hoofdroutes: `organisation -> organisation`, `organisation -> space`, `space -> organisation`
- belangrijke velden: `result`, `status`, `date`, `_created`, `_creatd`, `_modified`, `note`, `ref`, `user`

Een favorite is een signaal binnen matching/selectie, geen definitieve keuze tenzij `result` of `status` dat ondersteunt.

#### Views, clicks en zichtbaarheid

Collectie `CLICKS` legt interacties vast.

Belangrijke routes:

- `visitors -> organisation`
- `organisation -> organisation`
- `visitors -> content`
- `visitors -> space`
- enkele kleinere routes naar `person`, `transaction`, `activity`

Belangrijke velden:

- `type`: onder andere `profile`, `display`, `website`, `mailto`, `content`, `callto`
- `date`, `_created`
- `source`
- `url`

Bevestigde interpretatie:

- `type == "profile"` betekent profielclick: een bezoeker klikt naar/op het profiel van de leverancier.
- `type == "display"` betekent lijstweergave/view: een leverancier is weergegeven in een overzichtslijst.
- `type == "website"`, `mailto`, `callto` kunnen duiden op doorklik/contactinteractie.
- `type == "content"` kan duiden op contentclick.

Gebruik `profile` en `display` volgens de bevestigde NKC-definities; benoem bij andere clicktypes beperkingen.

#### Visitors

Collectie `visitors` bevat bezoeker- en selectiehulpcontext.

Belangrijke velden:

- `date`, `_created`
- `software`
- `source.*` zoals `utm_source`, `utm_medium`, `utm_campaign`, `gclid`, `gtm.start`
- `branche.*`, `category.*`, `employee.*`
- `questions[].question_profile`, `questions[].question_supplier`, `questions[].software`
- `leadinfo.*`
- `status`, `state`, `delivery_status`

Let op datumkwaliteit: `visitors.date` bevat een extreem toekomstige waarde in het profiel. Altijd live filteren op geldige periode.

#### Tags en taxonomie

Collecties:

- `tag`: documentcollectie met tags, categorieen, vragen, softwarelabels.
- `TAGS`: actieve/algemene edgecollectie.
- `TAGS_BU`: backup of historische variant, niet primair tenzij gevraagd.
- `REQUIREMENTS`: `tag -> question`, `tag -> tag`
- `question`: requirements/vragen.

Belangrijke routes:

- `TAGS`: `organisation -> tag`, `tag -> tag`, `content -> tag`, `tag -> organisation`
- `TAGS_BU`: vooral `organisation -> tag`
- `REQUIREMENTS`: `tag -> question`, `tag -> tag`

#### Content en artikelen

Collecties:

- `content`
- `article`
- `CONTENTS`
- `ARTICLES`
- `FILES`, `file` voor bijlagen
- `TAGS` voor content-tagging
- `CLICKS` voor contentinteracties

Belangrijke routes:

- `ARTICLES`: `content -> article`
- `CONTENTS`: `content -> content`, `organisation -> content`, `space -> content`, `organisation -> organisation`
- `TAGS`: `content -> tag`
- `CLICKS`: `visitors -> content`, `organisation -> content`

#### Activiteiten en communicatie

Collecties:

- `activity`
- `FEED`
- `TO`
- `FROM`
- `OWNERS`
- `CONTACTS`

Belangrijke routes:

- `FEED`: `organisation/person/dossier/space -> activity`
- `TO`: `activity -> person`, `activity -> organisation`
- `FROM`: `activity -> person`
- `OWNERS`: `activity -> person/space/organisation/visitors`, `dossier -> person`, `file -> person`
- `CONTACTS`: `organisation -> person`

`activity.type` bevat onder andere `meeting`, `email`, `todo`, `message`, `phone`, `comment`.

#### Locatie

Collecties:

- `location`
- `ADDRESS`

Route:

- `ADDRESS`: `organisation -> location`

Belangrijke velden:

- `location.city`
- `location.region`
- `location.country`
- `location.latitude`
- `location.longitude`
- `location.street`
- `location.zipcode`

Adresvelden kunnen gevoelig zijn. Voor directie-BI bij voorkeur aggregatie op `region`, `country`, eventueel `city`.

#### Codes en branchemapping

Collecties:

- `code_sbi`
- `code_sic`

Belangrijke velden:

- `code_sbi._key`, `branche`, `category`, `SBI_branche`, `SBI_category`
- `code_sic._key`, `branche`, `category`, `SIC_branche`, `SIC_category`
- Let op veld `branche ` met spatie: bevat nulls in het profiel en is niet hetzelfde als `branche`.

Deze collecties kunnen gebruikt worden om `leadinfo.branch_code` of `leadinfo.branch_code_sic87` te duiden, maar alleen als key-mapping live klopt.

---

## 3. Collection map

### 3.1 Kerncollecties

| Collectie | Type | Rol | Belangrijkste velden | Relaties | Waarschuwingen |
|---|---:|---|---|---|---|
| `organisation` | document | Centrale entiteit voor leads, suppliers, references, resellers, consultants | `_created`, `type`, `status`, `_status`, `customer_type`, `customer_typ`, `lifecycle`, `lead_status`, `leadinfo.*`, `match_score`, `match_type`, `result`, `status_*`, `customer_type_*` | Wordt gebruikt door `LEADS`, `SUPPLIERS`, `DOSSIERS`, `CONTACTS`, `MATCHES`, `FAVORITES`, `CLICKS`, `TAGS`, `ADDRESS`, `FEED`, enz. | `type` is belangrijkste rolveld. Statusvelden hebben veel varianten en hoofdletterverschillen. Namen en embedded data kunnen gevoelig zijn. |
| `person` | document | Contactpersonen, gebruikers, invite/contactrecords | `_created`, `_type`, `type`, `parent_type`, `status`, `language`, `clicks`, `rating`, `organisation` | `CONTACTS: organisation -> person`, `TO`, `FROM`, `OWNERS` | Embedded `organisation` komt incidenteel voor maar is niet de primaire route. `_key` kan e-mailachtig zijn en gevoelig. |
| `dossier` | document | Selectiecase/aanvraag/behoefte | `_created`, `date`, `number`, `software`, `status`, `fase`, `type`, `dossier_type`, `budget.*`, `timeline.*`, `supplier`, `match`, `reason[]`, `requirements[]`, `scope.*` | `DOSSIERS: organisation -> dossier`, `FEED: dossier -> activity`, `OWNERS: dossier -> person` | `date` is beter gevuld dan `_created`. `meeting[].date` en `phone[].date` kunnen tekstachtig zijn. `supplier` is deels string/deels object en waarschijnlijk vrij ingevuld. |
| `visitors` | document | Website-/selectiehulpbezoekers en trackingcontext | `_created`, `date`, `software`, `source.*`, `branche.*`, `category.*`, `employee.*`, `questions[]`, `leadinfo.*`, `status`, `state` | `CLICKS: visitors -> organisation/content/...`, `OWNERS: activity -> visitors` | `date` bevat mogelijk outliers/future dates. `software` komt als string en array voor. `leadinfo` is geen leadrelatie naar supplier. |
| `tag` | document | Taxonomie, labels, branche/category/question/software tags | `_created`, `_modified`, `date`, `tag`, `name`, `type`, `branche`, `category`, `question*`, `software`, `parent`, `path`, `order`, `status` | `TAGS`, `TAGS_BU`, `REQUIREMENTS` | `name` kan gevoelig gemarkeerd zijn. Meerdere labelvelden. `type` is niet altijd gevuld. |
| `content` | document | Contentpagina's, kennis, HTML, nieuws, info, bestanden | `_created`, `_modified`, `date`, `medium`, `type`, `software[]`, `website`, `banner_date`, `lifecycle*`, `cols[]`, `components[]` | `CONTENTS`, `ARTICLES`, `TAGS`, `CLICKS`, `FILES`, `REFERENCES` | Veel geneste CMS-velden en typvarianten. Gebruik vooral `medium`, `type`, `software[]`, datums en relaties voor BI. |
| `activity` | document | Activiteiten, mails, meetings, todo's, calls, messages | `_created`, `_modified`, `date`, `done`, `priority_date`, `type`, `status`, `stage`, `template`, `subject`, `result.*`, `sentences[]` | `FEED`, `TO`, `FROM`, `OWNERS`, `CLICKS` | Tekstvelden en transcripties kunnen gevoelig zijn. `date` bevat toekomstige waarden. |
| `location` | document | Locaties/adressen | `_created`, `_modified`, `city`, `region`, `country`, `latitude`, `longitude`, `street`, `zipcode`, `type` | `ADDRESS: organisation -> location` | Adresvelden gevoelig. `street` en `zipcode` zijn soms als datumachtig herkend, maar functioneel adresvelden. |
| `question` | document | Requirement- of selectievragen | `name`, `description`, `token`, `type`, `value`, `order` | `REQUIREMENTS: tag -> question` | `token`, `name`, `description` gevoelig. Kleine collectie. |
| `article` | document | Artikelen | `date`, `state`, `title`, `summary`, `image` | `ARTICLES: content -> article` | `title` en `summary` gevoelig gemarkeerd. Kleine collectie. |
| `file` | document | Bestanden en afbeeldingen | `_created`, `_modified`, `name`, `format`, `location`, `bytes`, `token`, `type` | `FILES`, `OWNERS` | `name`, `token` gevoelig. |
| `template` | document | E-mail/templates | `_created`, `_modified`, `date`, `type`, `name`, `group`, `subject`, `html`, `text`, `from`, `bcc`, `bccs` | `LEADS` bevat route naar template; `activity.result` kan template bevatten | Template-inhoud kan operationeel/gevoelig zijn. |
| `slot` | document | Afspraak-/beschikbaarheidslots | `_created`, `_modified`, `date`, `duration`, `hour`, `minute`, `period`, `type`, `name` | `SLOTS` | Typfoutwaarde `ohtend` in `period`; behandel als variant van ochtend alleen als expliciet genormaliseerd. |
| `space` | document | Workspace/root context, o.a. NKC en archive | `_key`, `name`, `status`, `type`, `settings.columns[]`, `service[]`, `role[]` | Veel edges starten vanaf `space`, onder andere `LEADS`, `SUPPLIERS`, `RESELLERS`, `SLOTS`, `ROOT` | Slechts enkele documenten. Gebruik vooral als contextanker, niet als businessvolume. |

### 3.2 Edgecollecties voor kernprocessen

| Collectie | Type | Rol | Edge-routes | Belangrijkste velden | Waarschuwingen |
|---|---:|---|---|---|---|
| `LEADS` | edge | Leadregistratie vanuit workspace naar organisaties | `space -> organisation`, `space -> template` | `_created`, `_modified`, `date`, `result`, `lead_result`, `status`, `result_*`, `status_*`, `user.*`, `index`, `test` | Primair een edge, niet de leadorganisatie zelf. Voor leaddefinitie kiezen tussen `LEADS` en `organisation.type == "lead"`. |
| `DOSSIERS` | edge | Koppelt organisaties aan dossiers | `organisation -> dossier` | `_created`, `_modified`, `date`, `user.*`, `note.*`, `edit` | `date` is nauwelijks gevuld; voor dossierdatum meestal `dossier.date` gebruiken. |
| `MATCHES` | edge | Match tussen organisaties, waarschijnlijk zoekende partij/lead en supplier | `organisation -> organisation`, `space -> organisation` | `_created`, `status`, `rating`, `result`, `profile`, `profile_date`, `status_*`, `result_*`, uservelden per status/result | Richting is waarschijnlijk relevant maar moet per analyse gevalideerd worden met `organisation.type` aan beide kanten. |
| `FAVORITES` | edge | Favorieten/selecties binnen matching | `organisation -> organisation`, `organisation -> space`, `space -> organisation` | `_created`, `_creatd`, `_modified`, `date`, `result`, `status`, `result_*`, `status_*`, `profile`, `profile_date`, `ref.*`, `user.*`, `test`, `visible` | Typfout `_creatd` is belangrijk. `anonimous` is exact zo gespeld. `result` en `status` hebben verschillende betekenissen. |
| `CLICKS` | edge | Clicks, profielclicks, lijstweergaven/views en contentinteracties | `visitors -> organisation`, `organisation -> organisation`, `visitors -> content`, `visitors -> space`, enz. | `_created`, `_modified`, `date`, `type`, `source`, `url`, `user.*` | `profile` = profielclick; `display` = lijstweergave/view. Niet automatisch conversie. |
| `SUPPLIERS` | edge | Supplierrelaties vanuit space of organisatie naar organisatie | `space -> organisation`, `organisation -> organisation` | `_created`, `_modified`, `date`, `user.*`, `test` | Leveranciers zelf zitten in `organisation`; gebruik deze edge als relatie/registratie. |
| `CONTACTS` | edge | Organisatie-contactpersoonrelatie | `organisation -> person`, `space -> person` | `_created`, `_modified`, `date`, `main`, `role`, `ref.*`, `show`, `test`, `user.*` | `test` komt voor; `role` kan string of array zijn. |
| `TAGS` | edge | Tagging van organisaties/content/tags | `organisation -> tag`, `tag -> tag`, `content -> tag`, `tag -> organisation` | `_created`, `_modified`, `import`, `test`, `user.*` | Primaire tag-edge. Edge-richting meestal `organisation/content -> tag`, maar er bestaan `tag -> organisation` edges. |
| `TAGS_BU` | edge | Backup/historische tagging | `organisation -> tag`, `tag -> organisation` | `_created`, `_modified`, `import`, `test` | Niet primair gebruiken tenzij expliciet backup/historie gevraagd. |
| `ADDRESS` | edge | Organisatie naar locatie | `organisation -> location`, klein aantal andere routes | `_created`, `_modified`, `user.*` | Gevoelige adresdata in `location`. |
| `FEED` | edge | Entiteit naar activiteit/transactie | `organisation -> activity`, `person -> activity`, `dossier -> activity`, `space -> activity`, `organisation -> transaction` | `_created`, `_modified`, `date`, `_dossier`, `test`, `user.*` | Goed voor tijdlijnen rond organisaties/dossiers. |
| `TO` | edge | Activiteit naar ontvanger | `activity -> person`, `activity -> organisation` | `_created`, `_modified`, `role`, `user.*` | Vooral communicatieanalyse. |
| `FROM` | edge | Activiteit naar afzender | `activity -> person` | `_created`, `_modified`, `user.*` | Vooral communicatieanalyse. |
| `OWNERS` | edge | Eigenaar/verantwoordelijke koppeling | `activity -> person/space/organisation/visitors`, `dossier -> person`, `file -> person` | `_created`, `_modified`, `requirements[]`, `show`, `user.*` | `requirements[]` kan inhoudelijk zijn; namen/descriptions gevoelig. |
| `CONTENTS` | edge | Contentstructuur en koppeling organisatie-content | `content -> content`, `organisation -> content`, `space -> content`, `organisation -> organisation` | `_created`, `_modified`, `order`, `profile`, `profile_date`, `display`, `attrs.*`, `user.*` | `order` is CMS-volgorde, niet order/omzet. |
| `ARTICLES` | edge | Content naar artikel | `content -> article` | `_from`, `_to` | Simpele koppelcollectie. |
| `REFERENCES` | edge | Referenties tussen organisaties/content/personen | `organisation -> organisation`, `content -> person`, `space -> organisation`, `content -> organisation` | `_created`, `_modified`, `date`, `profile`, `profile_date`, `note`, `user.*` | Niet verwarren met `organisation.type == "reference"`. |
| `CONSULTANTS` | edge | Consultant-/ervaringrelaties tussen organisaties | `organisation -> organisation`, `space -> organisation` | `_created`, `date`, `note`, `user.*` | `note` gevoelig; kleine collectie. |
| `RESELLERS` | edge | Resellerrelaties | `space -> organisation`, `space -> space` | `_created`, `date`, `test`, `user.*` | Kleine collectie. |
| `REQUIREMENTS` | edge | Tag naar vraag/tag requirements | `tag -> question`, `tag -> tag` | `order` | Kleine collectie; gebruik voor vraagstructuur. |
| `SLOTS` | edge | Space/person naar slot | `space -> slot`, `person -> slot`, `slot -> person` | `_created`, `user.*` | Edge-richting varieert. |
| `FILES` | edge | Entiteit naar file | `organisation -> file`, `content -> file` | `_created`, `_dossier`, `user.*` | Kleine collectie. |
| `ROOT` | edge | Space-rootrelatie | `space -> space` | `_from`, `_to` | Technische context. |

### 3.3 Aanvullende en legacycollecties

| Collectie | Type | Rol | Belangrijkste velden | Waarschuwingen |
|---|---:|---|---|---|
| `x_matches` | document | Legacy/alternatieve matchdocumenten | `date`, `_lead`, `_supplier`, `lead`, `supplier`, `rating`, `result`, `description`, `note` | Gebruik apart van `MATCHES`; niet zomaar samenvoegen zonder deduplicatie en definitie. |
| `numbers` | document | Nummer/name mapping of tellerachtige records | `name`, `number` | Betekenis per record onduidelijk; niet gebruiken voor KPI tenzij expliciet onderzocht. |
| `code_sbi` | document | SBI-branche/category mapping | `_key`, `branche`, `category`, `SBI_branche`, `SBI_category`, `name`, `branche ` | Veld `branche ` met spatie bevat nulls; niet verwarren met `branche`. |
| `code_sic` | document | SIC-branche/category mapping | `_key`, `branche`, `category`, `SIC_branche`, `SIC_category`, `name`, `branche ` | Veld `branche ` met spatie bevat nulls. |
| `status` | document | Statusmetadata/stappen | `_key`, `id`, `description`, `stage`, `staging`, `role`, `type`, `value`, `title`, `prompt` | Kleine referentiecollectie; tekstvelden kunnen gevoelig zijn. |
| `transaction` | document | Credittransacties | `_created`, `date`, `credits`, `saldo`, `type`, `name`, `user.*` | Alleen credits, geen omzet. |
| `persons`, `knows` | document/edge | Voorbeeld/testachtige person graph | `persons.name`, `knows.vertex` | Lijkt los van NKC-kern. Niet gebruiken voor BI tenzij expliciet gevraagd. |
| `CC`, `log`, `order`, `ORDERS`, `STUDENTS`, `TRANSACTIONS`, `type` | leeg | Geen businesswaarde op basis van profiel | Geen velden | Niet gebruiken voor metrics totdat live data bestaat. |

---

## 4. Relatiegrafen en queryroutes voor veelvoorkomende vragen

### 4.1 Organisatie als centrale hub

```text
organisation
  OUTBOUND CONTACTS -> person
  OUTBOUND DOSSIERS -> dossier
  OUTBOUND TAGS -> tag
  OUTBOUND ADDRESS -> location
  OUTBOUND FEED -> activity
  INBOUND/OUTBOUND MATCHES -> organisation
  INBOUND/OUTBOUND FAVORITES -> organisation/space
  INBOUND/OUTBOUND SUPPLIERS -> organisation/space
  INBOUND CLICKS <- visitors
```

Gebruik deze route voor vragen als:

- hoeveel leveranciers zijn er;
- welke leveranciers krijgen profielclicks;
- hoeveel dossiers heeft een zoekende organisatie;
- welke tags hangen aan leveranciers;
- welke organisaties zitten in welke lifecycle/status;
- welke activiteiten zijn gekoppeld aan een organisatie.

### 4.2 Zoekende partij naar dossier

Primaire route:

```text
organisation(type == "lead" of andere leaddefinitie)
  OUTBOUND DOSSIERS
dossier
```

AQL-patroon:

```aql
FOR org IN organisation
  FILTER org.type == "lead"
  FOR d IN OUTBOUND org DOSSIERS
    RETURN { org: org._id, dossier: d._id, status: d.status, software: d.software }
```

Let op:

- `DOSSIERS._created` is beperkt gevuld.
- Gebruik voor dossierdatum meestal `dossier.date`, en alleen bij noodzaak `dossier._created`.
- Dossierstatus staat in `dossier.status`; fase in `dossier.fase`.

### 4.3 Zoekende partij naar contacten

```text
organisation
  OUTBOUND CONTACTS
person
```

Voor contactaantallen per organisatie:

```aql
FOR org IN organisation
  LET contacts = (
    FOR p IN OUTBOUND org CONTACTS
      RETURN p._id
  )
  RETURN { organisation: org._id, contactCount: LENGTH(UNIQUE(contacts)) }
```

Let op:

- `CONTACTS.test` kan testrelaties markeren.
- Persoonlijke velden niet tonen in directieoverzichten.

### 4.4 Leadregistratie via workspace

```text
space
  OUTBOUND LEADS
organisation
```

Voor leadedges:

```aql
FOR e IN LEADS
  FILTER STARTS_WITH(e._to, "organisation/")
  LET org = DOCUMENT(e._to)
  RETURN { edge: e._id, organisation: e._to, orgType: org.type, status: e.status, result: e.result }
```

Let op:

- `LEADS` meet de relatie/registratie, niet noodzakelijk een unieke leadorganisatie.
- Dedupliceer op `e._to` voor unieke organisaties.
- Tel op `e._id` voor leadregistraties.

### 4.5 Leveranciers via organisatietype

Primaire leverancierdefinitie:

```aql
FOR org IN organisation
  FILTER org.type == "supplier"
  RETURN org
```

Aanvullende supplierrelaties:

```text
space/organisation
  OUTBOUND SUPPLIERS
organisation
```

Gebruik beide routes alleen samen als je duidelijk rapporteert:

- leveranciers als documentrol: `organisation.type == "supplier"`;
- supplierrelaties: edges in `SUPPLIERS`;
- unieke supplierorganisaties uit beide bronnen: deduplicatie op `_id`.

### 4.6 Match tussen lead/zoekende partij en leverancier

Primaire route:

```text
organisation
  OUTBOUND MATCHES
organisation
```

Verificatie van rollen:

```aql
FOR e IN MATCHES
  LET fromOrg = DOCUMENT(e._from)
  LET toOrg = DOCUMENT(e._to)
  FILTER fromOrg != null AND toOrg != null
  RETURN {
    match: e._id,
    fromType: fromOrg.type,
    toType: toOrg.type,
    status: e.status,
    rating: e.rating,
    result: e.result
  }
```

Voor leveranciergerichte matchanalyse:

```aql
FOR supplier IN organisation
  FILTER supplier.type == "supplier"
  LET inbound = (
    FOR e IN MATCHES
      FILTER e._to == supplier._id
      RETURN e
  )
  RETURN { supplier: supplier._id, matches: LENGTH(inbound) }
```

Let op:

- De richting in `MATCHES` is niet volledig semantisch gegarandeerd.
- Controleer live of leveranciers vooral aan `_to` staan via `toOrg.type == "supplier"`.
- `MATCHES.status`, `MATCHES.rating` en `MATCHES.result` zijn verwant maar niet identiek.

### 4.7 Longlist/shortlist routes

Mogelijke bronnen:

```text
LEADS.result / LEADS.lead_result / LEADS.result_Longlist / LEADS.result_Shortlist
MATCHES.result_shortlist / MATCHES.result_Shortlist / MATCHES.status_selected
FAVORITES.result_shortlist / FAVORITES.result_Shortlist / FAVORITES.result_selected
```

Planning:

1. Kies bron:
   - leadproces: `LEADS`
   - matchproces: `MATCHES`
   - favorieten/selecties: `FAVORITES`
2. Gebruik case-insensitive waardecontrole op `result`/`status`.
3. Controleer ook datumvelden met exacte veldnamen.

Voorbeeld voor shortlist-signalen in `MATCHES`:

```aql
FOR e IN MATCHES
  FILTER LOWER(e.result || "") == "shortlist"
     OR HAS(e, "result_shortlist")
     OR HAS(e, "result_Shortlist")
  RETURN e
```

### 4.8 Favorites

```text
organisation/space
  OUTBOUND/INBOUND FAVORITES
organisation/space
```

Voor supplierfavorites:

```aql
FOR e IN FAVORITES
  LET fromOrg = DOCUMENT(e._from)
  LET toOrg = DOCUMENT(e._to)
  FILTER toOrg != null AND toOrg.type == "supplier"
  RETURN { favorite: e._id, supplier: toOrg._id, result: e.result, status: e.status, date: e.date }
```

Let op:

- `FAVORITES._creatd` is een typfoutveld met hoge dekking in het profiel.
- Gebruik datumfallback: `date`, `_created`, `_creatd`, `_modified`, `user.date`, afhankelijk van vraag.

### 4.9 Clicks, views en leverancierinteractie

```text
visitors
  OUTBOUND CLICKS
organisation/content/space
```

Voor leverancierinteracties:

```aql
FOR e IN CLICKS
  LET target = DOCUMENT(e._to)
  FILTER target != null AND IS_SAME_COLLECTION("organisation", target)
  RETURN { target: e._to, type: e.type, date: e.date, source: e.source }
```

Bevestigde interpretatie van `CLICKS.type`:

- `profile`: profielclick; bezoeker klikt naar/op het profiel van de leverancier.
- `display`: lijstweergave/view; leverancier is weergegeven in een overzichtslijst.
- `website`: websiteclick.
- `mailto`: mail/contactclick.
- `callto`: belclick.
- `content`: contentclick.

Voor views/clicks naar leveranciers:

- filter targetorganisatie op `organisation.type == "supplier"` als supplieranalyse gevraagd wordt;
- tel events op `CLICKS._id`;
- tel unieke bezoekers op `CLICKS._from` wanneer `_from` een `visitors/...` id is;
- tel unieke leveranciers op `CLICKS._to`.

### 4.10 Visitor naar selectiehulpcontext

```text
visitors
  fields: software, branche.*, category.*, questions[], leadinfo.*, source.*
```

Voor selectiehulpsegmentatie:

```aql
FOR v IN visitors
  FILTER v.software == "erp" OR v.software == "ERP"
  COLLECT branche = v.branche.tag WITH COUNT INTO n
  RETURN { branche, n }
```

Let op:

- `branche` en `category` kunnen object, array of null zijn.
- `software` kan string of array zijn.
- Gebruik typechecks.

### 4.11 Tags bij organisaties

```text
organisation
  OUTBOUND TAGS
tag
```

Voor tags per supplier:

```aql
FOR org IN organisation
  FILTER org.type == "supplier"
  FOR t IN OUTBOUND org TAGS
    RETURN { supplier: org._id, tag: t._id, tagType: t.type, tag: t.tag, name: t.name }
```

Let op:

- `TAGS` bevat ook `tag -> organisation`.
- Gebruik in definitieve analyses de richting die bij de vraag past.
- `TAGS_BU` alleen als backup/historie.

### 4.12 Content naar artikel en tags

```text
content
  OUTBOUND ARTICLES -> article
  OUTBOUND TAGS -> tag
  OUTBOUND/INBOUND CONTENTS -> content
  INBOUND CLICKS <- visitors
```

Voor contentclicks:

```aql
FOR e IN CLICKS
  FILTER STARTS_WITH(e._to, "content/")
  LET c = DOCUMENT(e._to)
  RETURN { content: e._to, medium: c.medium, type: c.type, clickType: e.type, date: e.date }
```

### 4.13 Activiteitentijdlijn bij organisatie of dossier

Organisatie:

```text
organisation
  OUTBOUND FEED
activity
```

Dossier:

```text
dossier
  OUTBOUND FEED
activity
```

Aanvullend:

```text
activity
  OUTBOUND TO -> person/organisation
  OUTBOUND FROM -> person
  OUTBOUND OWNERS -> person/space/organisation
```

Gebruik voor pipeline- en communicatieoverzichten `activity.type`, `activity.status`, `activity.stage`, `activity.date`, `activity.done`.

---

## 5. Metric-recepten

### 5.1 Algemene meetregels

Voor elke metric:

1. Definieer de businessvraag.
2. Kies primaire collectie of edge.
3. Kies telniveau:
   - documentcount: `COUNT`
   - edgecount: `COUNT`
   - unieke organisatie: `COUNT_DISTINCT(_id)`
   - unieke relatie: `COUNT_DISTINCT(edge._id)`
   - unieke bezoeker: `COUNT_DISTINCT(CLICKS._from)` waar `_from` visitor is
4. Kies datumveld en fallback.
5. Kies filters:
   - status/result;
   - `type`;
   - periode;
   - software;
   - supplier/lead rol;
   - testrecords.
6. Rapporteer beperkingen.

### 5.2 Leveranciers

#### Metric: aantal leverancierorganisaties

Primaire definitie:

```aql
FOR org IN organisation
  FILTER org.type == "supplier"
  COLLECT WITH COUNT INTO n
  RETURN n
```

Varianten:

- Supplierrelaties via `SUPPLIERS`.
- Unieke suppliers in `SUPPLIERS._to`.
- Suppliers die interacties hebben via `CLICKS`.
- Suppliers met matches via `MATCHES`.

Beperkingen:

- `organisation.type == "supplier"` is een documentrol.
- `SUPPLIERS` is een relatiecollectie.
- Beide kunnen overlappen of verschillen.

#### Metric: leveranciers per status

```aql
FOR org IN organisation
  FILTER org.type == "supplier"
  COLLECT status = org.status WITH COUNT INTO n
  RETURN { status, n }
```

Alternatieve statusvelden:

- `_status`
- `customer_type`
- `customer_typ`
- `lifecycle`
- `lead_status`

Gebruik niet automatisch als kwaliteitsmaat.

#### Metric: leveranciers met profielclicks

```aql
FOR e IN CLICKS
  FILTER e.type == "profile"
  LET org = DOCUMENT(e._to)
  FILTER org != null AND org.type == "supplier"
  COLLECT supplier = org._id WITH COUNT INTO profileClicks
  RETURN { supplier, profileClicks }
```

Beperkingen:

- `CLICKS.type == "profile"` is een profielclick, geen lijstweergave/view.
- Eventcount is niet gelijk aan unieke bezoekers.

#### Metric: leveranciers met websiteclicks/contactclicks

```aql
FOR e IN CLICKS
  FILTER e.type IN ["website", "mailto", "callto"]
  LET org = DOCUMENT(e._to)
  FILTER org != null AND org.type == "supplier"
  COLLECT supplier = org._id, type = e.type WITH COUNT INTO n
  RETURN { supplier, type, n }
```

Gebruik als interactiesignaal, niet als conversie.

#### Metric: leveranciers met matches

```aql
FOR e IN MATCHES
  LET toOrg = DOCUMENT(e._to)
  FILTER toOrg != null AND toOrg.type == "supplier"
  COLLECT supplier = toOrg._id, status = e.status, result = e.result WITH COUNT INTO n
  RETURN { supplier, status, result, n }
```

Controleer live of suppliers vooral in `_to` zitten. Als niet, gebruik rolvalidatie op beide kanten.

### 5.3 Zoekende partijen

#### Metric: aantal leadorganisaties

```aql
FOR org IN organisation
  FILTER org.type == "lead"
  COLLECT WITH COUNT INTO n
  RETURN n
```

Alternatieve leaddefinities:

- `LEADS` edgecount.
- Unieke organisaties met inkomende `LEADS`.
- Organisaties met dossiers via `DOSSIERS`.
- Visitors met `leadinfo`.

Rapporteer definitie expliciet.

#### Metric: leadorganisaties met dossier

```aql
FOR org IN organisation
  FILTER org.type == "lead"
  LET dossierIds = (
    FOR d IN OUTBOUND org DOSSIERS
      RETURN d._id
  )
  FILTER LENGTH(dossierIds) > 0
  RETURN { org: org._id, dossierCount: LENGTH(UNIQUE(dossierIds)) }
```

#### Metric: zoekende partijen per lifecycle

```aql
FOR org IN organisation
  FILTER org.type == "lead"
  COLLECT lifecycle = org.lifecycle WITH COUNT INTO n
  RETURN { lifecycle, n }
```

Let op:

- `lifecycle` kan string of array zijn.
- Voor arrays: `FOR lc IN TO_ARRAY(org.lifecycle)` maar alleen als je array/stringvarianten bewust normaliseert.

#### Metric: bezoekers per branche/category/software

Gebruik `visitors`.

Voor software:

```aql
FOR v IN visitors
  LET sw = LOWER(TO_STRING(v.software))
  COLLECT software = sw WITH COUNT INTO n
  RETURN { software, n }
```

Let op:

- `software` kan array zijn; bovenstaande reduceert arrays mogelijk onhandig. Betere route:

```aql
FOR v IN visitors
  LET sws = IS_ARRAY(v.software) ? v.software : [v.software]
  FOR sw IN sws
    FILTER sw != null AND sw != ""
    COLLECT software = LOWER(sw) WITH COUNT INTO n
    RETURN { software, n }
```

### 5.4 Dossiers

#### Metric: aantal dossiers

```aql
FOR d IN dossier
  COLLECT WITH COUNT INTO n
  RETURN n
```

#### Metric: dossiers per status

```aql
FOR d IN dossier
  COLLECT status = d.status WITH COUNT INTO n
  RETURN { status, n }
```

#### Metric: dossiers per fase

```aql
FOR d IN dossier
  COLLECT fase = d.fase WITH COUNT INTO n
  RETURN { fase, n }
```

Let op:

- `fase` is stringachtig met numerieke waarden zoals `"0"`, `"3"`, enz.
- Gebruik geen betekenis voor fasen zonder mapping. De collectie `status` kan context bieden maar is niet rechtstreeks gekoppeld.

#### Metric: dossiers per software

```aql
FOR d IN dossier
  COLLECT software = LOWER(d.software) WITH COUNT INTO n
  RETURN { software, n }
```

#### Metric: dossiers met gekoppelde organisatie

```aql
FOR e IN DOSSIERS
  LET org = DOCUMENT(e._from)
  LET d = DOCUMENT(e._to)
  FILTER org != null AND d != null
  COLLECT orgType = org.type, dossierStatus = d.status WITH COUNT INTO n
  RETURN { orgType, dossierStatus, n }
```

#### Metric: dossierdoorlooptijd

Mogelijke datumvelden:

- start: `dossier.date` of `dossier._created`
- eind/signalen: `dossier.status_*`, `dossier.timeline.*`, `activity.done`, `MATCHES.status_*`

Gebruik alleen als beide datums betrouwbaar en betekenisvol zijn. Rapporteer altijd:

- welk startveld;
- welk eindveld;
- hoeveel dossiers buiten de berekening vallen door ontbrekende datum.

### 5.5 Leads

#### Metric: leadedgecount

```aql
FOR e IN LEADS
  FILTER STARTS_WITH(e._to, "organisation/")
  COLLECT WITH COUNT INTO n
  RETURN n
```

#### Metric: unieke leadorganisaties via LEADS

```aql
FOR e IN LEADS
  FILTER STARTS_WITH(e._to, "organisation/")
  COLLECT org = e._to
  COLLECT WITH COUNT INTO n
  RETURN n
```

#### Metric: leads per status/result

```aql
FOR e IN LEADS
  FILTER STARTS_WITH(e._to, "organisation/")
  COLLECT status = e.status, result = e.result WITH COUNT INTO n
  RETURN { status, result, n }
```

#### Metric: leadstatus tijdlijn

Datumkeuze:

- `LEADS._created`: aanmaak edge, relatief bruikbaar.
- `LEADS._modified`: wijziging edge.
- `LEADS.date`: beperkt gevuld.
- `LEADS.user.date`: actiegebruikersdatum.
- `LEADS.status_*` en `LEADS.result_*`: specifieke status-/resultdatumvelden.

Voor statuswijzigingen:

```aql
FOR e IN LEADS
  FILTER HAS(e, "status_Klaar")
  RETURN { lead: e._to, statusDate: e.status_Klaar }
```

Let op exact veldnamen met spaties:

- `status_Naar Dave`
- `status_Shortlist Advies`
- `status_Shortlist Intake`
- `status_Shortlist Matching`
- `result_Dossier check`

Gebruik bracketnotatie in AQL voor velden met spaties:

```aql
e["status_Naar Dave"]
e["result_Dossier check"]
```

### 5.6 Matches

#### Metric: aantal matches

Primaire definitie:

```aql
FOR e IN MATCHES
  COLLECT WITH COUNT INTO n
  RETURN n
```

#### Metric: matches per status/rating/result

```aql
FOR e IN MATCHES
  COLLECT status = e.status, rating = e.rating, result = e.result WITH COUNT INTO n
  RETURN { status, rating, result, n }
```

Interpretatie:

- `status`: actuele of administratieve status.
- `rating`: matchbeoordeling of leveringsstatus.
- `result`: uitkomstcategorie of fase.
- Gebruik geen van deze velden zonder label in visualisatie.

#### Metric: matches naar supplier

```aql
FOR e IN MATCHES
  LET supplier = DOCUMENT(e._to)
  FILTER supplier != null AND supplier.type == "supplier"
  COLLECT supplierId = supplier._id WITH COUNT INTO n
  RETURN { supplierId, n }
```

Validatie van richting:

```aql
FOR e IN MATCHES
  LET f = DOCUMENT(e._from)
  LET t = DOCUMENT(e._to)
  FILTER f != null AND t != null
  COLLECT fromType = f.type, toType = t.type WITH COUNT INTO n
  RETURN { fromType, toType, n }
```

Gebruik de uitkomst van deze live validatie voordat je leveranciers in `_to` hard aanneemt.

#### Metric: historische/legacy matches

Bron: `x_matches`

```aql
FOR x IN x_matches
  COLLECT rating = x.rating, result = x.result WITH COUNT INTO n
  RETURN { rating, result, n }
```

Beperkingen:

- `x_matches` heeft geen edge-id routes maar stringvelden `_lead`, `_supplier`, `lead`, `supplier`.
- Combineer niet automatisch met `MATCHES`.
- Gebruik als aparte historische bron of na deduplicatie.

### 5.7 Longlists en shortlists

#### Metric: longlist-signalen

Mogelijke definitie op `LEADS`:

```aql
FOR e IN LEADS
  FILTER LOWER(e.result || "") == "longlist"
     OR HAS(e, "result_Longlist")
  COLLECT WITH COUNT INTO n
  RETURN n
```

#### Metric: shortlist-signalen in LEADS

```aql
FOR e IN LEADS
  FILTER LOWER(e.result || "") == "shortlist"
     OR LOWER(e.lead_result || "") == "shortlist"
     OR HAS(e, "result_Shortlist")
     OR HAS(e, "status_Shortlist Advies")
     OR HAS(e, "status_Shortlist Intake")
     OR HAS(e, "status_Shortlist Matching")
  COLLECT WITH COUNT INTO n
  RETURN n
```

#### Metric: shortlist-signalen in MATCHES

```aql
FOR e IN MATCHES
  FILTER LOWER(e.result || "") == "shortlist"
     OR HAS(e, "result_shortlist")
     OR HAS(e, "result_Shortlist")
  COLLECT WITH COUNT INTO n
  RETURN n
```

#### Metric: shortlist/favorite via FAVORITES

```aql
FOR e IN FAVORITES
  FILTER LOWER(e.result || "") == "shortlist"
     OR HAS(e, "result_shortlist")
     OR HAS(e, "result_Shortlist")
  COLLECT WITH COUNT INTO n
  RETURN n
```

Rapporteer altijd bron en definitie. Longlist/shortlist zijn geen aparte collecties.

### 5.8 Favorites

#### Metric: favorites totaal

```aql
FOR e IN FAVORITES
  COLLECT WITH COUNT INTO n
  RETURN n
```

#### Metric: favorites per result/status

```aql
FOR e IN FAVORITES
  COLLECT result = e.result, status = e.status WITH COUNT INTO n
  RETURN { result, status, n }
```

#### Metric: favorite supplierdoelen

```aql
FOR e IN FAVORITES
  LET target = DOCUMENT(e._to)
  FILTER target != null AND target.type == "supplier"
  COLLECT supplier = target._id, result = e.result WITH COUNT INTO n
  RETURN { supplier, result, n }
```

Datumfallback voor favorites:

1. `FAVORITES.date`
2. `FAVORITES._created`
3. `FAVORITES._creatd`
4. `FAVORITES._modified`
5. `FAVORITES.user.date`

Gebruik niet alle velden tegelijk zonder deduplicatie.

### 5.9 Clicks en views

#### Metric: eventcount per clicktype

```aql
FOR e IN CLICKS
  COLLECT type = e.type WITH COUNT INTO n
  RETURN { type, n }
```

#### Metric: profielclicks van suppliers

```aql
FOR e IN CLICKS
  FILTER e.type == "profile"
  LET org = DOCUMENT(e._to)
  FILTER org != null AND org.type == "supplier"
  COLLECT supplier = org._id WITH COUNT INTO n
  RETURN { supplier, profileClicks: n }
```

#### Metric: lijstweergaven/views van suppliers

```aql
FOR e IN CLICKS
  FILTER e.type == "display"
  LET org = DOCUMENT(e._to)
  FILTER org != null AND org.type == "supplier"
  COLLECT supplier = org._id WITH COUNT INTO n
  RETURN { supplier, lijstweergaves: n }
```

#### Metric: unieke bezoekers per supplier

```aql
FOR e IN CLICKS
  FILTER STARTS_WITH(e._from, "visitors/")
  LET org = DOCUMENT(e._to)
  FILTER org != null AND org.type == "supplier"
  COLLECT supplier = org._id INTO rows = e._from
  RETURN { supplier, uniqueVisitors: LENGTH(UNIQUE(rows)) }
```

Beperkingen:

- `_from` kan ook `organisation`, `space` of andere collectie zijn.
- Alleen `visitors -> organisation` is zuivere visitorinteractie.
- `source` in `CLICKS` is niet hetzelfde als `visitors.source`.

### 5.10 Tags

#### Metric: organisaties per tag

```aql
FOR e IN TAGS
  FILTER STARTS_WITH(e._from, "organisation/") AND STARTS_WITH(e._to, "tag/")
  COLLECT tagId = e._to WITH COUNT INTO n
  LET t = DOCUMENT(tagId)
  RETURN { tagId, tag: t.tag, name: t.name, type: t.type, n }
```

#### Metric: leveranciers per tag

```aql
FOR e IN TAGS
  LET org = DOCUMENT(e._from)
  LET t = DOCUMENT(e._to)
  FILTER org != null AND org.type == "supplier" AND t != null
  COLLECT tagId = t._id, tag = t.tag, tagType = t.type WITH COUNT INTO n
  RETURN { tagId, tag, tagType, n }
```

#### Metric: content per tag

```aql
FOR e IN TAGS
  FILTER STARTS_WITH(e._from, "content/") AND STARTS_WITH(e._to, "tag/")
  LET c = DOCUMENT(e._from)
  LET t = DOCUMENT(e._to)
  RETURN { content: c._id, medium: c.medium, tag: t.tag, tagType: t.type }
```

### 5.11 Content

#### Metric: content per medium/type

```aql
FOR c IN content
  COLLECT medium = c.medium, type = c.type WITH COUNT INTO n
  RETURN { medium, type, n }
```

#### Metric: artikelen per state

```aql
FOR a IN article
  COLLECT state = a.state WITH COUNT INTO n
  RETURN { state, n }
```

#### Metric: contentclicks

```aql
FOR e IN CLICKS
  FILTER STARTS_WITH(e._to, "content/")
  LET c = DOCUMENT(e._to)
  COLLECT contentId = c._id, medium = c.medium, clickType = e.type WITH COUNT INTO n
  RETURN { contentId, medium, clickType, n }
```

#### Metric: contentstructuur

```aql
FOR e IN CONTENTS
  LET from = DOCUMENT(e._from)
  LET to = DOCUMENT(e._to)
  RETURN { from: e._from, to: e._to, order: e.order, profile: e.profile }
```

Let op:

- `CONTENTS.order` is CMS-volgorde, niet commerciele order.
- `content.cols[]` en `components[]` zijn complex en vooral CMS-configuratie.

### 5.12 Pipeline

Pipeline kan op meerdere niveaus worden geanalyseerd:

#### Organisatiepipeline

Velden:

- `organisation.status`
- `organisation._status`
- `organisation.customer_type`
- `organisation.lifecycle`
- `organisation.lead_status`
- `organisation.result`

Voorbeeld:

```aql
FOR org IN organisation
  COLLECT type = org.type, status = org.status, lifecycle = org.lifecycle WITH COUNT INTO n
  RETURN { type, status, lifecycle, n }
```

#### Dossierpipeline

Velden:

- `dossier.status`
- `dossier.fase`
- `dossier.type`
- `dossier.dossier_type`

```aql
FOR d IN dossier
  COLLECT status = d.status, fase = d.fase, type = d.type WITH COUNT INTO n
  RETURN { status, fase, type, n }
```

#### Matchpipeline

Velden:

- `MATCHES.status`
- `MATCHES.rating`
- `MATCHES.result`
- `MATCHES.status_*`
- `MATCHES.result_*`

```aql
FOR e IN MATCHES
  COLLECT status = e.status, rating = e.rating, result = e.result WITH COUNT INTO n
  RETURN { status, rating, result, n }
```

#### Activiteitenpipeline

Velden:

- `activity.type`
- `activity.status`
- `activity.stage`
- `activity.done`
- `activity.priority_date`

```aql
FOR a IN activity
  COLLECT type = a.type, status = a.status, stage = a.stage WITH COUNT INTO n
  RETURN { type, status, stage, n }
```

Gebruik pipeline als statusverdeling, niet als oorzaak of succesratio zonder definitie.

### 5.13 Tijdlijnen

#### Datumvelden per collectie

Gebruik bij voorkeur:

- `organisation`: `_created`, `status_*`, `customer_type_*`, `lifecycle_date`, `status_date`
- `dossier`: `date`, `_created`, `profile.date`, `timeline.*`, `case.date`
- `LEADS`: `_created`, `_modified`, `date`, `user.date`, `status_*`, `result_*`
- `MATCHES`: `_created`, `status_*`, `result_*`, `profile_date`
- `FAVORITES`: `date`, `_created`, `_creatd`, `_modified`, `user.date`, `result_*`, `status_*`
- `CLICKS`: `date`, `_created`
- `visitors`: `date`, `_created`, `source.gtm.start`
- `activity`: `date`, `_created`, `_modified`, `done`, `priority_date`
- `content`: `_created`, `_modified`, `date`, `website_date`, `banner_date`, `software_date`
- `tag`: `_created`, `_modified`, `date`
- `slot`: `date`, `_created`, `_modified`
- `transaction`: `date`, `_created`

#### Tijdlijnrecept

```aql
FOR e IN CLICKS
  FILTER e.date != null
  LET ts = DATE_TIMESTAMP(e.date)
  FILTER ts != null
  FILTER ts >= DATE_TIMESTAMP(@from) AND ts < DATE_TIMESTAMP(@to)
  COLLECT day = DATE_FORMAT(ts, "%yyyy-%mm-%dd") WITH COUNT INTO n
  SORT day
  RETURN { day, n }
```

Let op:

- `DATE_TIMESTAMP` op ongeldige tekst kan foutgevoelig zijn afhankelijk van ArangoDB-versie. Gebruik waar nodig prefiltering met `IS_STRING`.
- Filter outliers buiten de gevraagde periode.
- Noem hoeveel records geen bruikbare datum hebben als dat relevant is.

---

## 6. Variabelen- en veldinterpretatieregels

### 6.1 Identificatievelden

- `_id`: volledige ArangoDB document-id, bijvoorbeeld `organisation/...`.
- `_key`: sleutel binnen collectie; vaak gevoelig of technisch.
- `_rev`: technische revisie.
- `_from`, `_to`: edge-start en edge-einde.
- Gebruik `_id` voor joins met `DOCUMENT()`.
- Gebruik `_key` alleen als nodig en toon niet in dashboards tenzij technisch vereist.

### 6.2 Typevelden

Veel collecties hebben `type`:

- `organisation.type`: businessrol, zoals `lead`, `supplier`, `reference`, `reseller`, `consultant`.
- `dossier.type`: dossierclassificatie met numerieke stringwaarden.
- `tag.type`: tagcategorie, zoals `tag`, `category`, `question`, `software`, `user`.
- `content.type`: contenttype.
- `activity.type`: communicatie-/activiteitstype.
- `CLICKS.type`: interactietype.
- `template.type`: meestal `email` of `template`.
- `slot.type`: beschikbaarheidstype.

Regel: interpreteer `type` altijd collectie-specifiek.

### 6.3 Statusvelden

Status kan voorkomen als:

- `status`
- `_status`
- `lead_status`
- `customer_type`
- `customer_typ`
- `lifecycle`
- `stage`
- `staging`
- `result`
- `rating`
- `fase`

En als datumvelden:

- `status_*`
- `result_*`
- `customer_type_*`
- `lifecycle_*`

Regels:

1. `status` is niet overal hetzelfde.
2. `result` is vaak uitkomst/fase, maar per collectie verschillend.
3. `rating` in `MATCHES` en `x_matches` lijkt statusachtig, niet puur numerieke rating.
4. `fase` in `dossier` is string met numerieke codes; geen betekenis verzinnen.
5. Hoofdlettervarianten apart herkennen:
   - `result_shortlist` en `result_Shortlist`
   - `status_lost` en `status_Lost`
   - `status_prospect` en `status_Prospect`
   - `status_Klant`, `status_Lead`, `status_Geen`

### 6.4 Datumvelden

Datumvelden hebben meerdere namen:

- `_created`
- `_modified`
- `date`
- `user.date`
- `status_*`
- `result_*`
- `profile_date`
- `priority_date`
- `done`
- `*_date`

Regels:

1. Kies datum op basis van businessbetekenis.
2. Gebruik `_created` voor aanmaakmoment van document/edge.
3. Gebruik `date` wanneer het in die collectie het primaire eventmoment lijkt.
4. Gebruik `status_*` of `result_*` voor statusmomenten.
5. Gebruik `_modified` alleen voor wijzigingsanalyses of fallback.
6. Bij ontbrekende datum: tel wel volume zonder tijdlijn, of rapporteer uitsluiting.
7. Filter op redelijke periode om outliers te vermijden.

### 6.5 Softwarevelden

Software komt voor als:

- `visitors.software`
- `dossier.software`
- `tag.software`
- `content.software[]`
- `questions[].software`
- `organisation.software_date` en incidentele geneste `organisation[].software[]`

Regels:

- Normaliseer case voor analyse: `LOWER()`.
- `ERP` en `erp` moeten waarschijnlijk als dezelfde softwarecategorie worden gezien als de analyse dat wil.
- Controleer array/string-varianten.
- Gebruik geen softwareveld uit geneste incidentele `person.organisation[]` als primaire bron.

### 6.6 Branche en category

Velden:

- `visitors.branche.*`
- `visitors.category.*`
- `dossier.branche[]`
- `dossier.category[]`
- `tag.branche`
- `tag.category`
- `code_sbi.branche`, `code_sbi.category`, `SBI_branche`, `SBI_category`
- `code_sic.branche`, `code_sic.category`, `SIC_branche`, `SIC_category`

Regels:

- `branche` en `category` kunnen object, array, string of null zijn afhankelijk van collectie.
- Gebruik `tag` of `_id` als stabieler label wanneer aanwezig.
- Veld `branche ` met spatie is apart en niet hetzelfde als `branche`.
- Mapping via `code_sbi`/`code_sic` alleen gebruiken als de codevelden live matchen met `_key`.

### 6.7 Uservelden

Veel edgecollecties hebben:

- `user._id`
- `user.date`
- `user.name`
- soms `user.email`, `user.avatar`

Regels:

- Gebruik `user._id` voor interne aggregatie als nodig.
- Gebruik `user.name` niet in directiedashboards tenzij expliciet gevraagd.
- `user.date` kan actie-/registratiemoment zijn, maar niet altijd hetzelfde als eventdatum.
- `email` waarden zijn gevoelig.

### 6.8 Notes, descriptions en tekstvelden

Voorbeelden:

- `FAVORITES.note`
- `LEADS.notes`
- `REFERENCES.note`
- `CONSULTANTS.note`
- `x_matches.description`, `x_matches.note`
- `dossier.profile.description`
- `question.description`
- `activity.text`, `activity.sentences[].text`
- `article.summary`

Regels:

- Niet gebruiken voor standaard BI.
- Wel bruikbaar voor kwalitatieve analyses als expliciet gevraagd, maar anonimiseer/samenvat.
- Nooit als categorisch veld gebruiken zonder tekstnormalisatie en privacycheck.

### 6.9 Numerieke velden

Voorbeelden:

- `dossier.number`
- `dossier.budget.*`
- `organisation.match_score`
- `leadinfo.employees`, `leadinfo.employees_total`, `leadinfo.sales_volume`
- `transaction.credits`, `transaction.saldo`
- `tag.order`, `REQUIREMENTS.order`, `CONTENTS.order`
- `slot.hour`, `slot.duration`

Regels:

- Numerieke velden kunnen strings bevatten.
- Converteer alleen als live typecheck slaagt.
- `order` in CMS/requirements betekent volgorde, niet transactie.
- `credits` is creditmutatie, niet omzet.

---

## 7. Ambiguiteiten, datakwaliteit en typfouten

### 7.1 Ambiguiteiten per businessbegrip

#### Lead

Mogelijke bronnen:

- `organisation.type == "lead"`
- `LEADS` edges
- `visitors.leadinfo`
- `dossier`
- `x_matches.lead`

Aanbeveling:

- Voor "aantal leadorganisaties": gebruik `organisation.type == "lead"`.
- Voor "leadregistraties": gebruik `LEADS`.
- Voor "bezoekers met bedrijfsverrijking": gebruik `visitors.leadinfo`.
- Voor "selectietrajecten": gebruik `dossier`.

#### Leverancier

Mogelijke bronnen:

- `organisation.type == "supplier"`
- `SUPPLIERS`
- `MATCHES` target/source
- `FAVORITES` target/source
- `dossier.supplier`

Aanbeveling:

- Voor leveranciersbestand: `organisation.type == "supplier"`.
- Voor supplierrelaties/workspace: `SUPPLIERS`.
- Voor gedrag/interactie: supplierorganisaties als doel in `CLICKS`, `MATCHES`, `FAVORITES`.

#### Match

Mogelijke bronnen:

- `MATCHES`
- `x_matches`
- `dossier.match`
- `organisation.match_score`
- `FAVORITES.result == "match"`

Aanbeveling:

- Voor actuele matchrelaties: `MATCHES`.
- Voor historische vergelijking: `x_matches` apart.
- Voor favorietclassificatie: `FAVORITES.result`.

#### Shortlist

Mogelijke bronnen:

- `LEADS.result`, `LEADS.lead_result`, `LEADS.result_Shortlist`
- `MATCHES.result_shortlist`, `MATCHES.result_Shortlist`
- `FAVORITES.result_shortlist`, `FAVORITES.result_Shortlist`

Aanbeveling:

- Kies procesniveau: leadproces, matchproces of favorite/selectieproces.
- Combineer alleen met bronkolom en deduplicatie.

### 7.2 Veldvarianten en typfouten

Neem deze exact op in AQL wanneer relevant:

| Variant/typfout | Collectie | Interpretatie |
|---|---|---|
| `_creatd` | `FAVORITES` | Waarschijnlijk typfout van `_created`; bruikbaar als datumfallback. |
| `anonimous` | `FAVORITES` | Waarschijnlijk anonymous/anoniem; exact veld gebruiken. |
| `statuss` | `activity` | Typfoutvariant van status; zeer beperkt. |
| `bg\`1` | `tag` | Typfout/variant van background-veld. |
| `colums.count` | `content` | Typfoutvariant van columns/count. |
| `featuresss.rating` | `content` | Typfoutvariant in CMS-configuratie. |
| `branche ` | `code_sbi`, `code_sic` | Veldnaam met spatie; niet hetzelfde als `branche`. |
| `customer_typ` | `organisation` | Variant naast `customer_type`. |
| `ohtend` | `slot.period` | Typfoutvariant van ochtend, niet automatisch corrigeren zonder melding. |
| `result_Shortlist` vs `result_shortlist` | `MATCHES`, `FAVORITES` | Casevariant; beide controleren bij shortlistanalyses. |
| `status_Lost` vs `status_lost` | `organisation` | Casevariant; beide apart of genormaliseerd behandelen. |
| `status_Klant`, `status_Lead`, `status_Geen` | `organisation` | Nederlandstalige statusvarianten. |
| `status_Naar Dave`, `status_Shortlist Advies` | `LEADS` | Velden met spaties; bracketnotatie gebruiken. |
| `result_Dossier check` | `LEADS` | Veld met spatie; bracketnotatie gebruiken. |
| `question_supplier`, `question_profile`, `question_reference` | `tag`, `visitors.questions[]` | Veldvarianten voor selectievragen. |

### 7.3 Typevarianten

Velden met meerdere types:

- `visitors.software`: string en array.
- `visitors.source`: object en string.
- `visitors.branche`: object, array, null.
- `visitors.category`: object, array, null.
- `dossier.supplier`: string en object.
- `dossier.match`: string en array.
- `dossier.budget.*`: string en number.
- `organisation.lifecycle`: string en array.
- `tag._scope`: string en array.
- `CONTACTS.role`: string en array.
- `FAVORITES.ref`: object en null.
- `activity.result`: object, boolean en string.
- `activity.done`: string en boolean.
- `content.cols`: number en array.
- `transaction.saldo`: number en null.

Regel: gebruik `IS_ARRAY`, `IS_OBJECT`, `IS_STRING`, `IS_NUMBER`, `HAS` en veilige fallback.

### 7.4 Ontbrekende datums

Veel edges hebben beperkt gevulde `date` of `_created`.

Voorbeelden:

- `DOSSIERS.date` op edge zeer beperkt; gebruik vaak `dossier.date`.
- `LEADS.date` beperkt; gebruik vaak `LEADS._created` of statusvelden.
- `MATCHES._created` beperkt; status/result-datumvelden kunnen relevant zijn maar zijn ook beperkt.
- `FAVORITES._creatd` heeft hoge dekking, `_created` lager.
- `CONTACTS.date` beperkt; `_created` en `_modified` ook niet volledig.
- `ADDRESS._created` beperkt.

Regel:

- Als tijdlijnvraag: kies datumveld en vermeld dekking live.
- Als geen betrouwbaar datumveld: geef volume zonder tijdlijn of vraag om definitie.

### 7.5 Outliers en ongeldige datums

Profiel laat zien dat enkele datumvelden outliers bevatten:

- `visitors.date` heeft zeer toekomstige waarde.
- `activity.date` heeft toekomstige waarden.
- `leadinfo.founding_date` kan zeer oud zijn.
- `location.street` en `location.zipcode` zijn als datumachtig herkend door profielscan maar zijn functioneel adresvelden.
- `meeting[].date` en `phone[].date` in `dossier` zijn tekstachtig.

Regel:

- Filter altijd op gevraagde periode.
- Gebruik datumvelden alleen als ze functioneel datumveld zijn.
- Rapporteer uitgesloten records met ongeldige/out-of-range datums wanneer relevant.

### 7.6 Edge-richting

Gebruik deze primaire richtingen:

- `DOSSIERS`: `organisation -> dossier`
- `CONTACTS`: `organisation -> person`
- `ADDRESS`: `organisation -> location`
- `LEADS`: `space -> organisation`
- `SUPPLIERS`: `space -> organisation`, `organisation -> organisation`
- `MATCHES`: `organisation -> organisation`, `space -> organisation`
- `FAVORITES`: vooral `organisation -> organisation`, daarnaast `organisation -> space`, `space -> organisation`
- `CLICKS`: vooral `visitors -> organisation`, `visitors -> content`
- `TAGS`: vooral `organisation -> tag`, ook `content -> tag`, plus reverse/related tagroutes
- `FEED`: entiteit -> `activity`
- `TO`, `FROM`: `activity -> person/organisation`
- `OWNERS`: meestal `activity -> ...`, ook `dossier -> person`
- `ARTICLES`: `content -> article`
- `CONTENTS`: `content -> content`, `organisation -> content`

Regel:

- Definitieve KPI's: expliciete richting.
- Exploratie: `ANY` mag, maar rapportage moet daarna richting vastleggen.

---

## 8. AQL-planning heuristieken voor de agent

### 8.1 Begin bij de meest selectieve bron

Voorbeelden:

- Vraag: "profielclicks van leverancier X"
  - Start bij `CLICKS` met `type == "profile"` en `_to == supplier._id`.
- Vraag: "dossiers in periode"
  - Start bij `dossier` met datumfilter op `date`.
- Vraag: "matches per supplier"
  - Start bij `MATCHES`, join naar `organisation` op `_to`/`_from` en valideer `type`.
- Vraag: "tags bij suppliers"
  - Start bij `organisation` filter `type == "supplier"` of bij `TAGS` met `_from` prefix.

### 8.2 Gebruik collectieprefixen bij edges

Voor edgefiltering:

```aql
FILTER STARTS_WITH(e._from, "visitors/")
FILTER STARTS_WITH(e._to, "organisation/")
```

Dit voorkomt verkeerde routes binnen mixed edgecollecties zoals `CLICKS`, `MATCHES`, `FAVORITES`, `TAGS`, `CONTENTS`.

### 8.3 Valideer rollen via `DOCUMENT()`

Bij edges tussen `organisation -> organisation`:

```aql
LET f = DOCUMENT(e._from)
LET t = DOCUMENT(e._to)
FILTER f != null AND t != null
RETURN { fromType: f.type, toType: t.type }
```

Gebruik dit voor:

- `MATCHES`
- `FAVORITES`
- `SUPPLIERS`
- `REFERENCES`
- `CONSULTANTS`

### 8.4 Deduplicatie expliciet maken

Kies telniveau:

- Events: `COUNT(e)`
- Unieke edge-relaties: `COUNT_DISTINCT(e._id)` of `LENGTH(UNIQUE(...))`
- Unieke organisaties: dedupe op `organisation._id`
- Unieke bezoekers: dedupe op `CLICKS._from` waar `_from` visitor is
- Unieke dossiers: dedupe op `dossier._id`

Rapporteer het telniveau in de metricnaam.

### 8.5 Datumfilter veilig plannen

Voor datumvelden:

```aql
FILTER IS_STRING(doc.date)
LET ts = DATE_TIMESTAMP(doc.date)
FILTER ts != null
FILTER ts >= DATE_TIMESTAMP(@from)
FILTER ts < DATE_TIMESTAMP(@to)
```

Als `DATE_TIMESTAMP` niet veilig genoeg is in runtime, prefilter op string en gebruik een testquery om foutpatronen te vinden.

### 8.6 Array/string-normalisatie

Voor velden die array of string kunnen zijn:

```aql
LET values = IS_ARRAY(doc.software) ? doc.software : [doc.software]
FOR value IN values
  FILTER value != null AND value != ""
  COLLECT normalized = LOWER(value) WITH COUNT INTO n
  RETURN { normalized, n }
```

Gebruik dit voor:

- `software`
- `lifecycle`
- `role`
- `branche`
- `category`
- `_scope`

### 8.7 Object/array-variant bij branche/category

Voor `visitors.branche`:

```aql
LET b = v.branche
LET tags =
  IS_OBJECT(b) ? [b.tag] :
  IS_ARRAY(b) ? (
    FOR x IN b
      RETURN IS_OBJECT(x) ? x.tag : x
  ) :
  []
FOR tagValue IN tags
  FILTER tagValue != null AND tagValue != ""
  COLLECT branche = LOWER(tagValue) WITH COUNT INTO n
  RETURN { branche, n }
```

Pas vergelijkbare logica toe op `category`.

### 8.8 Bracketnotatie voor velden met spaties of speciale tekens

Gebruik:

```aql
doc["status_Naar Dave"]
doc["status_Shortlist Advies"]
doc["result_Dossier check"]
doc["branche "]
doc["bg`1"]
```

Niet:

```aql
doc.status_Naar Dave
doc.branche 
```

### 8.9 Case-insensitive labels

Voor status/result/software:

```aql
LET resultNorm = LOWER(TRIM(e.result || ""))
FILTER resultNorm == "shortlist"
```

Maar voor datumvelden met casevarianten moet je `HAS()` of bracketnotatie gebruiken:

```aql
FILTER HAS(e, "result_shortlist") OR HAS(e, "result_Shortlist")
```

### 8.10 Geen automatische joins op namen

Vermijd joins op:

- `name`
- `supplier`
- `lead`
- `organisation`
- vrije tekstvelden

Gebruik `_id`, `_from`, `_to` waar mogelijk.

`x_matches.lead` en `x_matches.supplier` zijn strings; behandel als legacy labels tenzij `_lead` en `_supplier` naar bestaande IDs verwijzen.

### 8.11 Testrecords

Als de vraag "operationeel", "productie" of "directie-KPI" impliceert, overweeg:

```aql
FILTER e.test != true
```

Maar alleen op collecties waar `test` bestaat:

- `LEADS`
- `SUPPLIERS`
- `RESELLERS`
- `CONTACTS`
- `TAGS`
- `TAGS_BU`
- `FAVORITES`
- `FEED`
- `CLICKS` heeft geen `test` in profiel
- `CONTENTS` heeft geen `test` in profiel

Rapporteer of testrecords zijn uitgesloten.

### 8.12 Gebruik `COLLECT` voor live profiling

Voor onbekende statusbetekenis:

```aql
FOR e IN MATCHES
  COLLECT status = e.status WITH COUNT INTO n
  SORT n DESC
  RETURN { status, n }
```

Voor edge-richtingvalidatie:

```aql
FOR e IN MATCHES
  LET f = DOCUMENT(e._from)
  LET t = DOCUMENT(e._to)
  FILTER f != null AND t != null
  COLLECT fromType = f.type, toType = t.type WITH COUNT INTO n
  SORT n DESC
  RETURN { fromType, toType, n }
```

### 8.13 Pipelinevraag altijd bronvast maken

Bij vragen zoals "hoeveel zitten er in de pipeline":

Vraag of definieer:

- organisatiepipeline: `organisation.status/lifecycle/customer_type`
- dossierpipeline: `dossier.status/fase/type`
- leadpipeline: `LEADS.status/result`
- matchpipeline: `MATCHES.status/rating/result`
- activiteitenpipeline: `activity.status/stage/type`

Als onduidelijk: geef meerdere tabellen naast elkaar, niet een samengestelde KPI.

### 8.14 Vermijd mix van `TAGS` en `TAGS_BU`

Gebruik standaard `TAGS`.

Gebruik `TAGS_BU` alleen voor:

- datakwaliteitsvergelijking;
- historische/backupvraag;
- expliciete vraag naar oude tagging.

### 8.15 Rapportage van beperkingen

Elke analyse met ambiguiteit bevat minimaal:

- gebruikte collecties;
- gebruikte definitie;
- datumveld;
- telniveau;
- filters;
- ontbrekende datums/velden;
- eventuele alternatieve bron die niet is meegenomen.

---

## 9. Voorbeelden van follow-up suggesties per analysegebied

### 9.1 Leveranciers

Mogelijke follow-up suggesties:

- "Wilt u leveranciers definieren als `organisation.type == supplier` of als organisaties met een `SUPPLIERS`-edge?"
- "Zal ik profielclicks (`CLICKS.type == profile`) en lijstweergaven/views (`CLICKS.type == display`) apart tonen?"
- "Wilt u leveranciers met matches rangschikken op aantal `MATCHES`, aantal unieke zoekende organisaties of op status/result?"
- "Zal ik testrelaties in `SUPPLIERS` uitsluiten?"
- "Wilt u segmentatie per tag via `TAGS` toevoegen?"

### 9.2 Zoekende partijen

Mogelijke follow-up suggesties:

- "Bedoelt u leadorganisaties (`organisation.type == lead`) of leadregistraties in `LEADS`?"
- "Wilt u zoekende partijen met of zonder dossier tellen?"
- "Zal ik segmenteren op `lifecycle`, `customer_type`, `status` of branche/category?"
- "Wilt u visitors uit selectiehulp meenemen, of alleen organisaties?"
- "Wilt u unieke organisaties of alle leadedges tellen?"

### 9.3 Dossiers

Mogelijke follow-up suggesties:

- "Wilt u dossiers tellen op `dossier.date` of op de koppeldatum in `DOSSIERS`?"
- "Wilt u statusverdeling op `dossier.status` of faseverdeling op `dossier.fase`?"
- "Zal ik dossiers koppelen aan organisatie via `DOSSIERS`?"
- "Wilt u softwareverdeling op basis van `dossier.software`?"
- "Wilt u dossiers zonder gekoppelde organisatie apart tonen?"

### 9.4 Leads

Mogelijke follow-up suggesties:

- "Wilt u leads als `LEADS`-edges, als `organisation.type == lead`, of als visitors met `leadinfo`?"
- "Wilt u pipelinevelden `LEADS.status` en `LEADS.result` apart zien?"
- "Wilt u shortlistfasen in `LEADS.status_Shortlist *` meenemen?"
- "Wilt u unieke leadorganisaties of alle registraties?"
- "Wilt u records met `LEADS.test == true` uitsluiten?"

### 9.5 Matches

Mogelijke follow-up suggesties:

- "Wilt u actuele matches uit `MATCHES` of legacy matches uit `x_matches`?"
- "Wilt u matchstatus (`status`), rating (`rating`) of result (`result`) als primaire dimensie?"
- "Zal ik eerst live valideren of suppliers meestal in `_to` staan?"
- "Wilt u matches per leverancier, per zoekende organisatie of per status?"
- "Wilt u `MATCHES.profile == true` als apart signaal tonen?"

### 9.6 Longlists en shortlists

Mogelijke follow-up suggesties:

- "Wilt u longlist/shortlist meten in `LEADS`, `MATCHES` of `FAVORITES`?"
- "Wilt u veldwaarden (`result == Shortlist`) en datumvelden (`result_Shortlist`) combineren?"
- "Wilt u casevarianten zoals `result_shortlist` en `result_Shortlist` samenvoegen?"
- "Wilt u unieke organisaties, unieke matches of alle statusmomenten tellen?"
- "Wilt u een tijdlijn op statusdatum of op edge-aanmaakdatum?"

### 9.7 Favorites

Mogelijke follow-up suggesties:

- "Wilt u alle favorites of alleen favorites richting suppliers?"
- "Wilt u `FAVORITES.result` of `FAVORITES.status` als classificatie gebruiken?"
- "Wilt u de datum baseren op `date`, `_created`, `_creatd` of `result_*`?"
- "Wilt u `note` buiten beschouwing laten vanwege gevoeligheid?"
- "Wilt u favorites vergelijken met matches of clicks als aparte signalen?"

### 9.8 Clicks en views

Mogelijke follow-up suggesties:

- "Wilt u eventcount of unieke bezoekers tellen?"
- "Wilt u `profile`, `display`, `website`, `mailto`, `callto` apart zien?"
- "Wilt u alleen `visitors -> organisation` of ook `organisation -> organisation` interacties meenemen?"
- "Wilt u leveranciers filteren op `organisation.type == supplier`?"
- "Wilt u campagnevelden uit `visitors.source.*` koppelen via visitor-id?"

### 9.9 Tags en branche/category

Mogelijke follow-up suggesties:

- "Wilt u tags uit `TAGS` of ook `TAGS_BU` meenemen?"
- "Wilt u tagdocumentvelden `tag`, `name`, `type`, `branche`, `category` tonen?"
- "Wilt u leveranciers per tag of leadorganisaties per tag?"
- "Wilt u SBI/SIC mapping via `code_sbi` of `code_sic` proberen?"
- "Wilt u string- en arrayvarianten van branche/category normaliseren?"

### 9.10 Content

Mogelijke follow-up suggesties:

- "Wilt u content tellen per `medium` of per `type`?"
- "Wilt u contentclicks via `CLICKS` meenemen?"
- "Wilt u artikelen via `ARTICLES` koppelen?"
- "Wilt u content-tags via `TAGS` tonen?"
- "Wilt u alleen gepubliceerde artikelen (`article.state`) bekijken?"

### 9.11 Pipeline

Mogelijke follow-up suggesties:

- "Bedoelt u organisatie-, dossier-, lead-, match- of activiteitenpipeline?"
- "Wilt u statusverdeling of tijdlijn per statusdatum?"
- "Wilt u `status`, `result`, `rating` en `stage` apart tonen?"
- "Wilt u alleen actuele statusvelden of ook historische `status_*` datumvelden?"
- "Wilt u records zonder status als aparte categorie opnemen?"

### 9.12 Tijdlijnen

Mogelijke follow-up suggesties:

- "Welk datumveld moet leidend zijn: `date`, `_created`, `_modified` of statusdatum?"
- "Wilt u records met ontbrekende datum uitsluiten of apart tellen?"
- "Wilt u dag-, week- of maandgranulariteit?"
- "Wilt u outliers buiten de gevraagde periode automatisch uitsluiten?"
- "Wilt u tijdlijnen per bron apart houden bij gecombineerde analyses?"
