// ════════════════════════════════════════════════════════
// leaderboardRepository.js — vedlikeholder ferdig-sorterte
// leaderboards/{klubbId}_{fane}-dokumenter.
//
// HVORFOR: playerCategoryRatings/playerAllround har ingen klubbId-felt,
// så ratinglistene måtte tidligere lese HELE samlingen (alle klubber,
// alle spillere) og filtrere/sortere i klienten -- se KVOTE.md. Denne
// modulen holder i stedet ett lite, ferdig-sortert dokument per
// klubb+fane, oppdatert i SAMME transaksjon som selve rating-skrivingen
// (lagreOktResultater/lagreAllroundFlere i firestoreRatingRepository.js, samt
// manuell rating-redigering i screens-ratingLists.js). Kostnaden
// flyttes dermed fra "les alt, hver gang noen åpner listen" til "skriv
// litt mer, når rating faktisk endres" -- og skriving skjer sjeldent
// (én gang per fullført økt/redigering) sammenlignet med lesing (hver
// gang noen åpner appen).
//
// FANE: 'allround' eller én av RatingKategori-verdiene fra
// domain-constants.js. Brukes 1:1 som del av dokument-IDen.
//
// FORMAT (leaderboards/{klubbId}_{fane}):
//   { klubbId, fane, rader: [{spillerId, verdi}, ...], oppdatert }
// rader er sortert synkende på verdi, kappet ved MAKS_RADER -- listen
// viser uansett aldri mer enn dette, se tegnRader() i
// screens-ratingLists.js.
// ════════════════════════════════════════════════════════

import { db, SAM, doc, getDoc, setDoc, runTransaction } from './firebase.js';

const MAKS_RADER = 50;

export function leaderboardRef(klubbId, fane) {
  return doc(db, SAM.LEADERBOARDS, `${klubbId}_${fane}`);
}

/**
 * Ren sammenslåing: nye verdier inn i eksisterende rader, sortert og kappet.
 * verdi === null fjerner spilleren (f.eks. for få kategorier til allround).
 */
export function slaSammenRader(rader, oppdateringer) {
  const berorte = new Set(oppdateringer.map(o => o.spillerId));
  return [...rader.filter(r => !berorte.has(r.spillerId)), ...oppdateringer.filter(o => o.verdi !== null)]
    .sort((a, b) => b.verdi - a.verdi)
    .slice(0, MAKS_RADER);
}

/**
 * Henter radene i ett leaderboard. Tom liste hvis dokumentet ikke finnes
 * ennå (f.eks. helt ny klubb). Lesefeil kastes videre, slik at en
 * nettverksfeil ikke vises (og caches) som "ingen ratinger".
 */
export async function hentLeaderboard(klubbId, fane) {
  if (!klubbId) return [];
  const snap = await getDoc(leaderboardRef(klubbId, fane));
  return snap.exists() ? (snap.data().rader ?? []) : [];
}

/**
 * Oppdaterer én spillers rad (manuell rating-redigering). Transaksjon: en
 * lesefeil avbryter hele skrivingen i stedet for å tømme listen, og
 * samtidige endringer kan ikke overskrive hverandre.
 */
export async function oppdaterLeaderboardRad(klubbId, fane, spillerId, verdi) {
  if (!klubbId) return;
  const ref = leaderboardRef(klubbId, fane);
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const rader = slaSammenRader(snap.exists() ? (snap.data().rader ?? []) : [], [{ spillerId, verdi }]);
    tx.set(ref, { klubbId, fane, rader, oppdatert: Date.now() });
  });
}

/**
 * Fjerner én spiller fra ett leaderboard-dokument (f.eks. ved
 * sletting av spiller). Trygt å kalle selv om spilleren ikke står i
 * listen (f.eks. utenfor topp 50) -- da er dette en no-op-skriving.
 */
export async function fjernFraLeaderboard(klubbId, fane, spillerId, batchHjelper = null) {
  if (!klubbId) return;
  const ref = leaderboardRef(klubbId, fane);
  let forrige;
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    forrige = snap.data();
  } catch (e) {
    console.error('[leaderboardRepository] Kunne ikke hente leaderboard før fjerning:', e);
    return;
  }
  const nyeRader = (forrige.rader ?? []).filter(r => r.spillerId !== spillerId);
  const data = { ...forrige, klubbId, fane, rader: nyeRader, oppdatert: Date.now() };
  if (batchHjelper) await batchHjelper.sett(ref, data);
  else await setDoc(ref, data);
}
