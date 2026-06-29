# NKC BI domeincontext

Deze context helpt de BI-agent om technische collecties en velden functioneel te interpreteren. Cijfers, aantallen en dashboards mogen nooit uit deze tekst komen; die moeten altijd uit ArangoDB komen.

## Platform

Nederlands Kenniscentrum helpt organisaties bij het orienteren, vergelijken en selecteren van softwareoplossingen. De publieke propositie draait onder andere om softwareselectie, leveranciers vergelijken en selectiehulp.

Op het platform komen twee hoofdgroepen samen:

- Softwarezoekende partijen: organisaties of personen die software zoeken, een selectiehulp gebruiken, content lezen, leveranciers bekijken of een aanvraag doen. Voorbeeld: BSG Energy.
- Softwareleveranciers: aanbieders van software die zichtbaar zijn in zoekresultaten, vergelijkingen, categoriepagina's, profielen, longlists, shortlists of matches. Voorbeeld: Pantheon.

## Belangrijke businessbegrippen

- Leverancier: softwareaanbieder. Kan in data voorkomen als supplier, organisation, vendor, reseller, software, provider of partner.
- Zoekende partij: organisatie/contactpersoon die software zoekt. Kan in data voorkomen als organisation, person, visitor, contact, lead, customer, dossier owner of requester.
- Dossier: selectiecase, aanvraag, traject of behoefte van een zoekende partij.
- Lead: signaal of aanvraag waarbij een zoekende partij mogelijk gekoppeld kan worden aan een leverancier. Een lead is niet automatisch een verkoop of conversie.
- Match: koppeling tussen een dossier/zoekende partij en een leverancier. Kan de basis zijn voor longlist, shortlist, favoriet of advies.
- Longlist: bredere lijst van mogelijke leveranciers voor een zoekende partij of dossier.
- Shortlist: kleinere selectie van relevante leveranciers voor een zoekende partij of dossier.
- Favoriet: leverancier of oplossing die door gebruiker, adviseur of systeem is gemarkeerd binnen een selectieproces.
- Lijstweergave: moment waarop een leverancier zichtbaar was in een lijst, zoekresultaat, vergelijking of selectieoverzicht.
- Profielweergave: moment waarop een leveranciersprofiel of softwareprofiel is bekeken.
- Click: interactie zoals doorklik, contactklik, websiteklik, CTA of navigatie naar leverancier/content.
- Content/artikel: kennisbank, gids, categoriepagina, blog, uitlegpagina of software-informatie die bezoekers helpt orienteren.

## Waarschijnlijke databasepatronen

- Documentcollecties bevatten vaak entiteiten zoals organisaties, personen, dossiers, bezoekers, content, artikelen, tags, statussen en transacties.
- Edgecollecties leggen relaties vast zoals organisatie-naar-contact, organisatie-naar-dossier, dossier-naar-leverancier, bezoeker-naar-click, content-naar-artikel of leverancier-naar-tag.
- Hoofdlettercollecties zijn vaak relaties/edges, bijvoorbeeld LEADS, MATCHES, FAVORITES, CLICKS, DOSSIERS, CONTACTS, SUPPLIERS, TAGS.
- Kleine technische spelfouten of veldvarianten kunnen voorkomen. Interpreteer flexibel, maar gebruik alleen velden die echt in het schema of profiel staan.

## Analyseprincipes

- Geef geen conclusies over prestaties, kwaliteit of oorzaak-gevolg. Presenteer alleen data, verdelingen, ranglijsten, tijdlijnen en duidelijke beperkingen.
- Gebruik domeincontext om betere AQL te schrijven, niet om ontbrekende data aan te vullen.
- Als datumvelden ontbreken of onzeker zijn, benoem dit expliciet.
- Als een term zoals lead, match, longlist of shortlist meerdere mogelijke collecties kan raken, kies de meest verdedigbare set en zet onzekerheid in limitations.
- Bij leveranciersvragen moet de agent letten op supplier/software/vendor/organisation-relaties en op views, clicks, lijstweergaves, profielweergaves, matches, favorites en leads.
- Bij zoekende-partijvragen moet de agent letten op organisation/person/visitor/dossier/contact-relaties en op selectiehulp-, requirement-, question-, status- en matchdata.
