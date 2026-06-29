# NKC BI Tool

Dedicated proof of concept voor de directie-BI tool.

## Starten

Dubbelklik op:

```text
START-BI-TOOL.cmd
```

Of start via de terminal:

```bash
npm run dev
```

Open daarna:

```text
http://127.0.0.1:5176
```

## Eerste online versie

De productieversie bestaat uit een Vite-build plus een kleine Node-server die
de app, login en server-side API's draait:

```bash
npm run build:prod
npm start
```

Standaard luistert de server op:

```text
http://127.0.0.1:3000
```

Voor hosting zijn deze waarden minimaal nodig:

```env
PORT=3000
SESSION_SECRET=
AUTH_SECURE_COOKIES=true
BI_AUTH_USERS=
ARANGO_URL=
ARANGO_DATABASE=
ARANGO_USER=
ARANGO_PASSWORD=
OPENAI_API_KEY=
OPENAI_MODEL=gpt-5.5
```

Zie `ENVIRONMENT.md` voor de volledige env-uitleg, inclusief loginhashes.

Maak wachtwoordhashes met:

```bash
npm run auth:hash -- "sterk-wachtwoord"
```

Zet ze daarna in `.env.local` of in de hostingomgeving:

```env
BI_AUTH_USERS=dave@nederlandskenniscentrum.nl=scrypt$...,michael@nederlandskenniscentrum.nl=scrypt$...,richard@nederlandskenniscentrum.nl=scrypt$...
```

De login gebruikt HTTP-only sessiecookies. Databasecredentials en OpenAI-key
worden nooit naar de browser gestuurd.

## ArangoDB

Vul lokaal `.env.local` in:

```env
ARANGO_URL=
ARANGO_DATABASE=
ARANGO_USER=
ARANGO_PASSWORD=
```

De browser praat niet rechtstreeks met ArangoDB. De app gebruikt lokaal
`/api/arango/status`, zodat databasecredentials server-side blijven.

## Vrije BI-vragen met LLM

Voor de eerste test gebruikt de app `/api/bi/ask`. Zonder AI-key geeft die
veilige tellingen uit ArangoDB terug. Met deze lokale env-vars maakt de server
een LLM-queryplan en voert daarna alleen gevalideerde read-only AQL uit:

```env
OPENAI_API_KEY=
OPENAI_MODEL=gpt-5.5
```

## Favorieten

Een favoriet bewaart het gevalideerde AQL-queryplan. Bij openen wordt de LLM
overgeslagen en wordt alleen de query opnieuw tegen ArangoDB uitgevoerd. De
data blijft dus vers, maar het overzicht is sneller.
