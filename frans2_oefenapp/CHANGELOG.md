# Changelog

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
