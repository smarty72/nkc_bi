# NKC BI Tool - deploy overdracht

Deze map bevat de NKC BI Tool met production server, loginlaag, ArangoDB-relay
en OpenAI/AQL-agent. De browser krijgt nooit ArangoDB- of OpenAI-secrets.

Het overdrachtspakket is kant-en-klaar bedoeld: `.env.production` kan worden
meegeleverd met de benodigde credentials en loginhashes. Deel het pakket daarom
alleen via een veilig kanaal.

## Runtime

- Node.js 20 LTS of nieuwer
- HTTPS via reverse proxy of hostingplatform
- Uitgaande toegang naar:
  - ArangoDB endpoint
  - OpenAI API

## Snelste deploy

Als de meegeleverde `dist` en `dist-server` mappen aanwezig zijn:

```bash
node dist-server/server/production-server.js
```

De server luistert standaard op poort `3000`, tenzij `PORT` anders is gezet.
Op Windows kan ook `START-PRODUCTION.cmd` gebruikt worden.

## Deploy vanaf source

```bash
npm install
npm run build:prod
npm start
```

## Env-vars

In dit pakket kan `.env.production` al ingevuld klaarstaan. De server leest
achtereenvolgens `.env`, `.env.local`, `.env.production` en daarna echte
server-env-vars. `.env.production.example` is alleen bedoeld als referentie als
de hostingomgeving liever losse env-vars beheert.

```env
PORT=3000
AUTH_SECURE_COOKIES=true
SESSION_SECRET=
BI_AUTH_USERS=
ARANGO_URL=
ARANGO_DATABASE=
ARANGO_USER=
ARANGO_PASSWORD=
OPENAI_API_KEY=
OPENAI_MODEL=gpt-5.5
BI_DOMAIN_CONTEXT_PATH=context/nkc-enriched-business-context.md
```

## Login/wachtwoorden

Zie ook `ENVIRONMENT.md` voor de complete env-uitleg.

Maak per gebruiker een hash:

```bash
npm run auth:hash -- "sterk-wachtwoord"
```

Zet daarna:

```env
BI_AUTH_USERS=dave@nederlandskenniscentrum.nl=scrypt$...,michael@nederlandskenniscentrum.nl=scrypt$...,richard@nederlandskenniscentrum.nl=scrypt$...
```

De wachtwoorden deel je apart via een veilig kanaal. Wachtwoordhashes mogen in
de env staan; platte wachtwoorden niet.

## Reverse proxy

Zet HTTPS voor de Node-server en proxy naar:

```text
http://127.0.0.1:3000
```

Belangrijk:

- `AUTH_SECURE_COOKIES=true` bij HTTPS.
- Laat `/api/*` naar dezelfde Node-server gaan.
- Geen static-only hosting gebruiken; de backend is nodig voor login, ArangoDB
  en OpenAI.

## Smoke-test

1. Open `/login`.
2. Login met een directie-account.
3. Open `/api/auth/me`; dit moet de ingelogde gebruiker teruggeven.
4. Klik in de app op `Live ArangoDB`; status moet bereikbaar zijn.
5. Stel een simpele vraag, bijvoorbeeld:

```text
Hoeveel leveranciers staan er in de database?
```

## Security-notes

- `.env.production` of `.env.local` met echte secrets alleen via een veilig
  kanaal delen.
- ArangoDB-credentials en OpenAI-key blijven server-side.
- De huidige login is bewust crude voor de eerste online versie.
- Voor langdurige productie later vervangen door Google Auth of SSO.

## Belangrijke routes

- `GET /login` - loginpagina
- `POST /login` - sessie starten
- `POST /logout` - sessie wissen
- `GET /api/auth/me` - huidige gebruiker
- `GET /api/arango/status` - ArangoDB status
- `POST /api/bi/ask` - vrije BI-vraag
- `POST /api/bi/run-saved` - opgeslagen query opnieuw draaien
