# Changelog

## 2.0.2

- **Filter op werkwoorden bij Woordenschat:**
  - Alle 257 Franse werkwoorden en werkwoordelijke uitdrukkingen in `curriculum.json` expliciet getagd als `"woordsoort": "werkwoord"`.
  - Nieuwe keuzelijst **Woordsoort** (`Alle woorden` / `Enkel werkwoorden`) in de oefenbalk met live aantallen per woordveld en deelthema, werkend over alle 4 de oefenmodi (*Woordentoets*, *Invuloefening*, *Zinsbouw-puzzel* en *Woordenlijst*).
  - Snelstartknop **⚡ Oefen werkwoorden (257)** op het Woordenschat-overzicht en werkwoord-aantallen per woordveld.

## 2.0.1

- **Vlottere Reactiedrill-flow & focus:**
  - Automatisch doorschuiven naar de volgende vraag bij niveau *Goed* of *Excellent* (met compacte bevestigingsbalk van de vorige reactie); verplichte herhaalstap blijft behouden bij lagere scores.
  - Volledige **Enter**-bediening tijdens actieve drills (opnemen/stoppen, tekst versturen en doorgaan) en autofocus voor tekstinvoer.
  - Gedeeld doelpatroon staat bovenaan in een afzonderlijk rustig kader; de actieve oefenkaart krijgt een afgescheiden focusweergave zonder overige tabbladafleiding tijdens de reeks.
- **Automatische retry bij overbelaste Gemini-modellen:** Backend-proxy herprobeert tijdelijke `429`/`500`/`502`/`503`/`504`- en netwerkfouten automatisch tot 3 keer met exponentiële backoff (en ondersteuning voor `Retry-After`).

## 2.0.0

- **Opslag per subdomein & automatische migratie:** Voortgang wordt overzichtelijk opgeslagen per domein (`users/<id>/meta.json`, `vocab.json`, `grammar.json`, `writing.json`, `speaking.json`) terwijl eigen leerkracht-oefeningen en reactiepatronen centraal gedeeld blijven in `shared/` (`custom_grammar.json`, `custom_reaction_sets.json`). Bestaande `progress.json` (v2) wordt bij het opstarten automatisch en verliesloos gemigreerd (met `progress.legacy.json` als back-up).
- **Meerdere gebruikersprofielen:** Maak aparte profielen aan, wissel snel via de keuzelijst bovenaan of beheer (toevoegen, hernoemen, verwijderen) via *Instellingen*.
- **Prompts naar configuratie:** Alle 16 Gemini-prompts en strikte `responseSchema`-definities verhuisd naar `prompts/*.json` met een centrale `runPrompt()`-runner.
- **Modulaire ES6-architectuur:** Monolithische `app.js` opgesplitst in 13 acyclische browser-ES6-modules (`js/*.js`) zonder externe bundlers, zonder inline `onclick`-handlers en met domein-gerichte serveropslag.
- **Automatische regressietestsuite:** Permanente verificatiescripts (`tests/run_tests.py` en `tests/logic_test.mjs`) voor leerplan, prompts, ES6-logica, opslagmigratie en beveiliging.

## 1.2.1

- Robuuste JSON-afhandeling bij alle Gemini-calls: `responseSchema` toegevoegd op Reactiedrill-beoordelingen, hogere `maxOutputTokens`, filteren van eventuele `thought`-delen, automatische reparatie van trailing comma's en 1× stille retry zodat `Expected double-quoted property name in JSON` niet meer voorkomt.

## 1.2.0

- Nieuwe functie **📚 Eigen voorbeelden & spreekpatronen** binnen *Spreken & Gesprek → Reactiedrill (1 zin)*:
  - Plak ruwe voorbeeldoefeningen van de leerkracht en laat Gemini ze automatisch herkennen en opsplitsen in losse oefenreeksen (of voeg manueel `Vraag || Antwoord`-paren toe zonder AI).
  - Elke reeks werkt op **twee manieren**: (1) **Exacte voorbeeldzinnen** inspreken (zonder generatie-tokens) of (2) als **sjabloon** gebruiken om gloednieuwe zinnen in datzelfde patroon te genereren voor eender welk ander woordveld.
  - Extra gerichte AI-beoordeling op het doelpatroon (ontkenning, `de/d'`, `le/la/les`, `y`, `l'y / les y`, `passé composé`, register) met behoud van audio-first en de verplichte herhaalstap.
- 7 kant-en-klare ingebouwde **Habiter**-voorbeeldreeksen meegeleverd (`reaction_templates.json`, 120 zinnen verdeeld over 7 spreekpatronen).

## 1.1.0

- Nieuwe spreekmodus **Reactiedrill (1 zin)** als opstap naar het volledige examengesprek: audio-first Franse vragen (met *Herhaal*, *Trager*, optionele *Toon vraagtekst* en *Reactiestarters*), directe 1-zin microfoonreactie (tu/vous), gerichte B1-recast en verplichte korte herhaalstap (*oral uptake*) bij fouten.
- Aparte teller en kaart voor **Reactiedrill (1 zin)** op het Dashboard onder *Taalbasis* (zonder de weging van het 30%-examengesprek te beïnvloeden) en volledige opslag in het *Spreekarchief*.

## 1.0.5

- Slimme selectie van Franse voorleesstemmen voor zowel Woordenschat als Spreken & Gesprek (met `voiceschanged`-preload, `fr-FR`/`fr_FR`-herkenning en voorkeur voor natuurlijke/neurale stemmen).
- Nieuwe stemkeuze + *Test stem*-knop toegevoegd in *Instellingen* (per toestel bewaard).
- Duidelijke melding wanneer een browser (zoals Firefox zonder Frans OS-spraakpakket) geen Franse spraakstem geïnstalleerd heeft.

## 1.0.4

- Overgeschakeld naar `host_network: true` + dual-stack IPv4/IPv6-binding (`::`) zodat zowel `http://homeassistant.local:8099` als `https://homeassistant.local:8443` direct op dezelfde netwerkstack als Home Assistant (`:8123`) werken zonder Docker-bridge proxy.
- `https_port` (standaard `8443`) direct instelbaar gemaakt onder Configuratie.

## 1.0.3

- Directe HTTP-poort (`8099/tcp`) nu ook rechtstreeks bereikbaar op het thuisnetwerk zonder Home Assistant-login (`http://homeassistant.local:8099`).
- Automatische HTTP → HTTPS redirect (301) op poort `8443` wanneer een browser per ongeluk `http://` i.p.v. `https://` opent (voorkomt `ERR_EMPTY_RESPONSE`).
- Interne TLS self-test bij opstarten gelogd in het tabblad Log.

## 1.0.2

- HTTPS-server verbeterd met per-verbinding TLS-handshake (`TLSThreadingHTTPServer`) en duidelijke TLS-logging zodat afgebroken browser-handshakes andere verbindingen nooit blokkeren.
- Zelf-ondertekend lokaal certificaat bijgewerkt naar 800 dagen met X.509 v3 `serverAuth`-extensies voor betere compatibiliteit met Chrome, Edge, Safari, iOS en Android.

## 1.0.1

- `python3` expliciet geïnstalleerd in de Alpine-container (`apk add --no-cache python3 openssl`) zodat de add-on ook op Home Assistant's standaard base image direct opstart.
- `DATA_DIR` expliciet geëxporteerd in `run.sh` voor s6-overlay compatibiliteit.

## 1.0.0

- Eerste volledige release als Home Assistant Add-on met Ingress-ondersteuning.
- Volledige leerstof Frans 2 (B1): 23 woordvelden (2.190 woorden), 17 grammatica-onderdelen, Schrijven (58%) en Spreken & Gesprek (38%).
- Persistente opslag in `/data` (`progress.json` en `config.json`).
- Optionele lokale HTTPS-listener op poort `8443` (met automatisch zelf-ondertekend certificaat of eigen `/ssl/`-certificaten) voor directe microfoonopname in de browser.
