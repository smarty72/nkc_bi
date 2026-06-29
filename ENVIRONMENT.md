# Environment configuratie

De BI-tool gebruikt server-side environment variables. De browser krijgt geen
ArangoDB-, OpenAI- of loginsecrets.

## Bestanden

- `.env.production.example` staat in Git en bevat alleen placeholders.
- `.env.production` staat op de server en bevat echte waarden. Dit bestand mag
  niet in Git.
- `.env.local` is voor lokale ontwikkeling en mag ook niet in Git.

De production server leest `.env`, `.env.local`, `.env.production` en daarna
echte server-env-vars. Waarden uit de hostingomgeving overschrijven dus lokale
env-bestanden.

## Login

Gebruikers staan in `BI_AUTH_USERS` als e-mail plus wachtwoordhash:

```env
BI_AUTH_USERS=dave@nederlandskenniscentrum.nl=scrypt$SALT$HASH,michael@nederlandskenniscentrum.nl=scrypt$SALT$HASH,richard@nederlandskenniscentrum.nl=scrypt$SALT$HASH
```

Maak per gebruiker een hash:

```bash
npm run auth:hash -- "wachtwoord"
```

Belangrijk:

- Zet nooit platte wachtwoorden in Git.
- Zet nooit echte hashes in `.env.production.example`.
- Deel tijdelijke wachtwoorden apart via een veilig kanaal.
- Gebruik `AUTH_SECURE_COOKIES=true` achter HTTPS.

## Minimale production env

```env
PORT=3000
AUTH_SECURE_COOKIES=true
SESSION_SECRET=
BI_AUTH_USERS=
ARANGO_URL=
ARANGO_DATABASE=
ARANGO_USER=
ARANGO_PASSWORD=
ARANGO_TLS_INSECURE=false
OPENAI_API_KEY=
OPENAI_MODEL=gpt-5.5
BI_DOMAIN_CONTEXT_PATH=context/nkc-enriched-business-context.md
```
