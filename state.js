// ════════════════════════════════════════════════════════
// state.js — all in-memory apptilstand samlet i én fil
//
// Tre tidligere separate filer (oktState, services, spillerCache) er
// slått sammen hit fordi ingen av dem representerer en beslutning som
// realistisk byttes ut uavhengig av de andre -- i motsetning til
// domain-rating-*.js-filene, som er bevisst holdt atskilt (se
// ARKITEKTUR.md) fordi DE representerer beslutninger du kan ville
// endre hver for seg (algoritme, baneoppsett, allround-metode).
// ════════════════════════════════════════════════════════

import {
  db, SAM, collection, query, where, getDocs,
  doc, setDoc, onSnapshot, serverTimestamp, runTransaction,
} from './firebase.js';
import { fordelSluttbaner } from './domain-rating-courtAssignment.js';

// ── Økt-tilstand ────────────────────────────────────────
// Admin gjør ingenting i appen mens selve treningen pågår (spillere
// flytter seg fysisk mellom baner uten at det registreres underveis) --
// denne delen holder styr på: hvem som er med, hvilke baner de startet
// på, og rekkefølgen admin trykker dem inn i ved slutten.
//
// FRA OG MED at baner er generert ("Start økt" trykket) speiles denne
// tilstanden også til Firestore (activeSessions/{klubbId}, se lenger
// ned i filen), slik at økten overlever en app-omstart og kan følges av
// andre enheter i sanntid. Før det (mens deltakere velges) er
// tilstanden fortsatt kun lokal -- det er en rask forberedelse der en
// omstart bare koster et par tastetrykk å gjenta. Selve rating-
// skrivingen (elo, historikk osv.) skjer fortsatt kun i
// ratingService.fullforOkt() ved slutt.
//
// ── sporListe (treningsspor) ──────────────────────────────────────
// Intern lagring er ALLTID en liste av spor: { oktId, konkurranse,
// deltakerIder, startBaner, plasseringer }[] -- selv en vanlig,
// enkelt-spor-økt er internt en liste med ÉTT element. Alle
// funksjonene under (plasserSpiller, osv.) opererer bevisst på
// "gjeldende spor" (index 0) -- skjermene for én aktivitet
// (activeSession/registerFinish/oktResultat) vet ikke noe om sporListe.
//
// Økter startes ALLTID med startFlereSpor(), også med én aktivitet (se
// screens-treningsspor.js). oktId lages da, følger økten i skyen, og er
// det som gjør at samme økt aldri kan lagres to ganger, og at én økt
// aldri kan overskrive eller slette en annen.
//
// hentOkt() "flater ut" spor 0 til toppnivå (samme felt som tidligere:
// .konkurranse, .deltakerIder, .startBaner, .plasseringer), pluss et
// nytt .sporListe-felt for fremtidig multi-spor-UI. Fremtidig kode kan
// bygge videre med en valgfri sporIndeks-parameter uten å røre disse
// filene igjen.

let okt = null;

function nyOktId(konkurranse) { return `${konkurranse}_${Date.now()}`; }

/** Internt: spor 0 -- det ENESTE sporet i dagens (og enn så lenge alltid) enkelt-spor-flyt. */
function gjeldendeSpor() {
  return okt?.sporListe?.[0] ?? null;
}

export function hentOkt() {
  const spor = gjeldendeSpor();
  if (!okt || !spor) return null;
  return { ...spor, sporListe: okt.sporListe };
}

/** Id-en som identifiserer hele økten (= første aktivitets id). */
export function hentGjeldendeOktId() { return gjeldendeSpor()?.oktId ?? null; }

/**
 * Bytter baneplassering mellom to spillere -- for manuell overstyring av
 * det automatisk genererte baneoppsettet (se veksleRedigeringsmodus() i
 * screens-activeSession.js). Ingen effekt om noen av spillerne ikke
 * finnes i startBaner, eller om de er samme spiller.
 */
export function byttSpillerePaBane(spillerIdA, spillerIdB) {
  const spor = gjeldendeSpor();
  if (!spor?.startBaner || spillerIdA === spillerIdB) return;
  const finnPosisjon = id => {
    for (const bane of spor.startBaner) {
      const i = bane.spillerIder.indexOf(id);
      if (i !== -1) return { bane, i };
    }
    return null;
  };
  const posA = finnPosisjon(spillerIdA);
  const posB = finnPosisjon(spillerIdB);
  if (!posA || !posB) return;
  const temp = posA.bane.spillerIder[posA.i];
  posA.bane.spillerIder[posA.i] = posB.bane.spillerIder[posB.i];
  posB.bane.spillerIder[posB.i] = temp;
}

export function plasserSpiller(spillerId) {
  const spor = gjeldendeSpor();
  if (!spor || spor.plasseringer.includes(spillerId)) return;
  spor.plasseringer.push(spillerId);
}

export function angreSisteePlassering() {
  const spor = gjeldendeSpor();
  if (spor) spor.plasseringer.pop();
}

export function erFerdigPlassert() {
  const spor = gjeldendeSpor();
  return !!spor && spor.plasseringer.length === spor.deltakerIder.length;
}

/** Regner ut sluttbane for hver plasserte spiller, se fordelSluttbaner(). */
export function beregnSluttbaner() {
  const spor = gjeldendeSpor();
  return fordelSluttbaner(spor.startBaner, spor.plasseringer);
}

export function nullstillOkt() { okt = null; }

// ── Multi-spor (treningsspor) ──────────────────────────────────────
// Lag oppå det som finnes over. Brukes av screens-treningsspor.js, som
// starter alle økter og viser økter med flere aktiviteter.

function sporVed(sporIndeks) {
  return okt?.sporListe?.[sporIndeks] ?? null;
}

/** Starter en økt med ett eller flere spor. sporValg: [{ konkurranse, deltakerIder }]. */
export function startFlereSpor(sporValg) {
  okt = {
    sporListe: sporValg.map(s => ({
      oktId: nyOktId(s.konkurranse),
      konkurranse: s.konkurranse,
      deltakerIder: [...s.deltakerIder],
      startBaner: null,
      plasseringer: [],
    })),
  };
}

export function hentSporListe() {
  return okt?.sporListe ?? [];
}

export function settStartBanerForSpor(sporIndeks, baner) {
  const spor = sporVed(sporIndeks);
  if (spor) spor.startBaner = baner;
}

export function plasserSpillerISpor(sporIndeks, spillerId) {
  const spor = sporVed(sporIndeks);
  if (!spor || spor.plasseringer.includes(spillerId)) return;
  spor.plasseringer.push(spillerId);
}

export function angreSisteePlasseringISpor(sporIndeks) {
  const spor = sporVed(sporIndeks);
  if (spor) spor.plasseringer.pop();
}

export function erFerdigPlassertISpor(sporIndeks) {
  const spor = sporVed(sporIndeks);
  return !!spor && spor.plasseringer.length === spor.deltakerIder.length;
}

export function alleSporFerdigPlassert() {
  const liste = hentSporListe();
  return liste.length > 0 && liste.every((_, i) => erFerdigPlassertISpor(i));
}

/** Regner ut sluttbane for hver plasserte spiller i ETT spor, se fordelSluttbaner(). */
export function beregnSluttbanerForSpor(sporIndeks) {
  const spor = sporVed(sporIndeks);
  return spor ? fordelSluttbaner(spor.startBaner, spor.plasseringer) : new Map();
}

// ── Delt RatingService-instans ─────────────────────────
// Satt opp én gang i app.js med ekte avhengigheter (Firestore-repo,
// pairwise-algoritme osv.), hentet herfra av skjermene som trenger
// den. Holder skjermene fri for å vite HVORDAN servicen er satt sammen.

let ratingService = null;

export function settRatingService(instans) { ratingService = instans; }
export function hentRatingService() { return ratingService; }

// ── Delt spillercache (id -> navn) ─────────────────────
// Hentes filtrert på aktiv klubb (samme mønster som lyttere.js i
// Stafettligaen: where('klubbId', '==', aktivKlubbId)). Cachen
// nullstilles automatisk når klubb byttes, slik at man aldri kan få
// tilgang til en annen klubbs spillere ved et uhell.

let aktivKlubbId = null;
let spillerKart = null; // Map<spillerId, navn>, gyldig for aktivKlubbId

// Overlay-cache for spillernavn som IKKE finnes i players-samlingen --
// typisk manuelt tillagte spillere (se leggTilManuellISpor() i
// screens-treningsspor.js), som kun eksisterer i minnet til den som
// la dem til og aldri skrives til Firestore. Holdt ADSKILT fra
// spillerKart (i stedet for å skrive inn i den) fordi hentSpillerKart()
// bruker "spillerKart er satt" som signal på at den ALLEREDE har hentet
// fra Firestore -- om vi skrev inn her først ville det signalet blitt
// feilaktig utløst før det ekte oppslaget noen gang skjedde, og ekte
// spillernavn ville aldri blitt lastet for en tilskuer.
let ekstraSpillerNavn = new Map();

export function settAktivKlubbId(id) {
  if (id !== aktivKlubbId) {
    aktivKlubbId = id;
    spillerKart = null; // ny klubb -- forkast forrige klubbs cache
    ekstraSpillerNavn = new Map();
  }
}

export function hentAktivKlubbId() { return aktivKlubbId; }

export async function hentSpillerKart() {
  if (spillerKart) return spillerKart;
  spillerKart = new Map();
  if (!aktivKlubbId) return spillerKart; // ingen klubb valgt -- ingen spillere
  try {
    const q = query(collection(db, SAM.SPILLERE), where('klubbId', '==', aktivKlubbId));
    const snap = await getDocs(q);
    snap.docs.forEach(d => spillerKart.set(d.id, d.data().navn ?? d.id));
  } catch (e) {
    console.error('[state] Kunne ikke hente spillere:', e);
  }
  return spillerKart;
}

export function leggTilLokalt(spillerId, navn) {
  if (!spillerKart) spillerKart = new Map();
  spillerKart.set(spillerId, navn);
}

export function navnFor(spillerId) {
  return spillerKart?.get(spillerId) ?? ekstraSpillerNavn.get(spillerId) ?? spillerId;
}

// ── "Min spiller" — husket identitet ────────────────────
// Lar en spiller slippe å velge seg selv på nytt hver gang -- brukt
// både av "Hvem er du?" i påmelding (screens-pamelding.js) og av "Min
// utvikling"-snarveien på hjemskjermen (screens-minUtvikling.js).
// Skoped per klubb i localStorage, samme mønster som admin-PIN-
// lagringen i admin.js (pb_admin_{klubbId}) -- et klubbytte på samme
// enhet skal aldri kunne forhåndsutfylle feil spiller.
function minSpillerNokkel(klubbId) {
  return `pb_min_spiller_${klubbId}`;
}

export function hentMinSpillerId() {
  if (!aktivKlubbId) return '';
  return localStorage.getItem(minSpillerNokkel(aktivKlubbId)) || '';
}

export function settMinSpillerId(spillerId) {
  if (!aktivKlubbId) return;
  if (spillerId) localStorage.setItem(minSpillerNokkel(aktivKlubbId), spillerId);
  else localStorage.removeItem(minSpillerNokkel(aktivKlubbId));
}

/**
 * Fletter inn spillernavn mottatt fra en delt økt (activeSessions) i
 * overlay-cachen -- dekker manuelt tillagte spillere, som en tilskuer
 * ellers aldri ville kunnet slå opp navnet på (se byggSpillerNavnKart()
 * lenger ned, som legger disse ved når økten deles/fullføres).
 */
export function flettInnSpillerNavn(spillerNavnKart) {
  if (!spillerNavnKart) return;
  Object.entries(spillerNavnKart).forEach(([id, navn]) => {
    if (!ekstraSpillerNavn.has(id)) ekstraSpillerNavn.set(id, navn);
  });
}

// ── Aktiv økt, delt via Firestore ───────────────────────
// Én dokument per klubb (activeSessions/{klubbId}) -- en klubb kjører
// aldri to økter samtidig. Speiler den lokale okt-tilstanden fra og med
// at baner er generert, se begrunnelse i kommentaren øverst i filen.
//
// Skriving skjer "fire-and-forget" fra skjermene (ikke awaited før
// navigering), slik at admin aldri må vente på nettverket for at UI-et
// skal reagere -- se tilsvarende resonnement rundt fullforOktRegistrering
// i registerFinish.js.

let aktivOktLytter = null; // avmeldingsfunksjon for gjeldende onSnapshot, om noen
let sisteSkyOkt = null;    // siste kjente innhold i activeSessions/{klubbId}, fra lytteren

/** Kastes når en ANNEN økt allerede er i gang for klubben. */
export class OktPagarFeil extends Error {
  constructor() { super('En annen økt er allerede i gang'); this.name = 'OktPagarFeil'; }
}

/** Øktens id i et activeSessions-dokument. null for dokumenter fra før oktId ble innført. */
function skyOktId(data) {
  return data?.oktId ?? data?.sporListe?.[0]?.oktId ?? null;
}

/** Sant hvis dokumentet er en pågående økt, og en annen enn oktId. */
function erAnnenPagaendeOkt(data, oktId) {
  if (!data || data.status === 'fullfort') return false;
  const id = skyOktId(data);
  return id !== null && id !== oktId;
}

function aktivOktRef() {
  const klubbId = hentAktivKlubbId();
  return klubbId ? doc(db, SAM.AKTIV_OKT, klubbId) : null;
}

/**
 * Bygger et lite navnekart {spillerId: navn} for de gitte spiller-IDene,
 * for å legges ved når økten deles/fullføres -- dette er det ENESTE
 * stedet en tilskuer kan få tak i navnet på en manuelt tillagt spiller,
 * siden slike aldri skrives til players-samlingen (se navnFor() over).
 */
function byggSpillerNavnKart(spillerIder) {
  const kart = {};
  spillerIder.forEach(id => { kart[id] = navnFor(id); });
  return kart;
}

function aktivOktDokument() {
  return {
    status: 'aktiv',
    oktId: hentGjeldendeOktId(),
    sporListe: okt.sporListe,
    spillerNavn: byggSpillerNavnKart(okt.sporListe.flatMap(s => s.deltakerIder)),
    oppdatert: serverTimestamp(),
  };
}

/**
 * Deler en NYSTARTET økt. Transaksjon: kaster OktPagarFeil i stedet for å
 * overskrive dersom klubben allerede har en pågående økt, også når to
 * admin-enheter starter samtidig.
 */
export async function startAktivOktISky() {
  const ref = aktivOktRef();
  if (!ref || !gjeldendeSpor()?.startBaner) return;
  const dokument = aktivOktDokument();
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const data = snap.exists() ? snap.data() : null;
    if (data && data.status !== 'fullfort' && skyOktId(data) !== dokument.oktId) throw new OktPagarFeil();
    tx.set(ref, dokument);
  });
}

/**
 * Skriver endringer i en økt som alt er i gang. No-op uten klubb/baner.
 * Vanlig setDoc (ikke transaksjon) med vilje: den legges i kø ved
 * nettbrudd og sendes når nettet er tilbake. Sjekken mot lytterens siste
 * data hindrer at en enhet som har hengt etter skriver over en nyere økt.
 */
export async function lagreAktivOktTilSky() {
  const ref = aktivOktRef();
  if (!ref || !gjeldendeSpor()?.startBaner) return;
  if (erAnnenPagaendeOkt(sisteSkyOkt, hentGjeldendeOktId())) throw new OktPagarFeil();
  await setDoc(ref, aktivOktDokument());
}

/** Felles for de to under. Rører ikke dokumentet hvis en annen økt er startet i mellomtiden. */
async function skrivFullfortTilSky(oktId, felter, spillerIder) {
  const ref = aktivOktRef();
  if (!ref) return;
  const dokument = {
    status: 'fullfort',
    oktId: oktId ?? null,
    ...felter,
    spillerNavn: byggSpillerNavnKart(spillerIder),
    oppdatert: serverTimestamp(),
  };
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (snap.exists() && erAnnenPagaendeOkt(snap.data(), oktId)) return;
    tx.set(ref, dokument);
  });
}

/**
 * Markerer den delte økten som fullført, MED resultatet vedlagt, i stedet
 * for å slette den med det samme -- slik at andre som følger økten (via
 * "Pågående økt"-kortet, se app.js) også får se resultatskjermen når
 * admin trykker "Fullfør økt". Selve slettingen skjer først når noen
 * trykker "Ferdig" på resultatskjermen, se lukkOktResultat() i
 * screens-oktResultat.js.
 */
export async function fullforAktivOktISky(resultat) {
  await skrivFullfortTilSky(
    resultat.oktId,
    { konkurranse: resultat.konkurranse, resultat },
    resultat.resultatPerSpiller.map(r => r.spillerId),
  );
}

/**
 * Som over, for en økt med FLERE aktiviteter (felt: resultater, en liste).
 */
export async function fullforFlereSporISky(resultater) {
  await skrivFullfortTilSky(
    resultater[0]?.oktId,
    { resultater },
    resultater.flatMap(r => r.resultatPerSpiller.map(x => x.spillerId)),
  );
}

/**
 * Fjerner den delte økten -- ved avbrytelse, eller når noen lukker
 * resultatskjermen. Sletter KUN hvis dokumentet fortsatt gjelder oktId:
 * den som lukker et gammelt resultat skal ikke kunne slette en ny økt.
 */
export async function slettAktivOktFraSky(oktId) {
  const ref = aktivOktRef();
  if (!ref) return;
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const id = skyOktId(snap.data());
    if (id !== null && id !== oktId) return;
    tx.delete(ref);
  });
}

/**
 * Setter den lokale okt-variabelen fra Firestore-data (gjenoppta/følg-med).
 * Leser sporListe (nytt format). Faller tilbake til det gamle, flate
 * formatet hvis et dokument skulle stå igjen i det formatet akkurat i
 * overgangsøyeblikket rundt en deploy -- ren sikkerhetsnett, ikke noe
 * som skal være i bruk under normal drift (se forsteSporData() under,
 * som dekker samme tilfelle for rå Firestore-data i app.js/live.js).
 */
export function gjenopprettOktLokalt(data) {
  const sporListe = data.sporListe ?? [{
    konkurranse: data.konkurranse,
    deltakerIder: data.deltakerIder ?? [],
    startBaner: data.startBaner ?? null,
    plasseringer: data.plasseringer ?? [],
  }];
  // oktId mangler kun på økter som ble startet før oktId ble innført.
  okt = { sporListe: sporListe.map(s => ({ ...s, oktId: s.oktId ?? nyOktId(s.konkurranse) })) };
  flettInnSpillerNavn(data.spillerNavn);
}

/**
 * Henter data for FØRSTE spor fra et rått activeSessions-dokument, til
 * bruk FØR noe er gjenopprettet lokalt -- f.eks. "pågående økt"-kortet
 * på hjemskjermen (app.js), som leser Firestore-data direkte. Samme
 * fallback til gammelt format som gjenopprettOktLokalt().
 */
export function forsteSporData(data) {
  if (!data) return null;
  return data.sporListe?.[0] ?? data;
}

/**
 * Lytter på aktiv økt for gitt klubb i sanntid. callback(data) kalles med
 * null når det ikke finnes noen aktiv økt. Meld automatisk av forrige
 * lytter (f.eks. ved klubbbytte) før ny lytting startes.
 */
export function lyttPaaAktivOkt(klubbId, callback) {
  stoppAktivOktLytting();
  if (!klubbId) { callback(null); return; }
  aktivOktLytter = onSnapshot(
    doc(db, SAM.AKTIV_OKT, klubbId),
    snap => {
      sisteSkyOkt = snap.exists() ? snap.data() : null;
      callback(sisteSkyOkt);
    },
    e => { console.error('[state] Lytting på aktiv økt feilet:', e); callback(null); },
  );
}

export function stoppAktivOktLytting() {
  if (aktivOktLytter) { aktivOktLytter(); aktivOktLytter = null; }
  sisteSkyOkt = null;
}
