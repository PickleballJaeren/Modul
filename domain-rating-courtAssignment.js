// ════════════════════════════════════════════════════════
// courtAssignment.js — ICourtAssignmentStrategy-implementasjon
//
// Komprimert stige: med N deltakere brukes baner 1 til floor(N/2), aldri
// mer enn ANTALL_BANER_MAKS. Spillerne sorteres synkende etter gjeldende
// rating i den ratingkategorien konkurransen tilhører, og fordeles to
// og to. Ved oddetall får NEDERSTE bane tre spillere, slik at ingen står
// alene på en bane. Er det færre baner enn det trengs, fordeles ALLE spillerne så
// jevnt som mulig, og de nederste banene får de ekstra (de rullerer) -- ingen faller ut
// av banelisten. Rekkefølgen INNAD på en bane har ingen betydning for rating-
// beregningen (se pairwiseAverageElo.js), så den er ikke definert her.
//
// Kontrakt (ICourtAssignmentStrategy):
//   genererBaner(spillereMedRating, antallBanerMaks) -> Bane[]
// der spillereMedRating = [{ spillerId, rating }, ...]
// og  Bane = { baneNr, spillerIder: string[] }
// ════════════════════════════════════════════════════════

import { ANTALL_BANER_MAKS } from './domain-constants.js';

export function genererBaner(spillereMedRating, antallBanerMaks = ANTALL_BANER_MAKS) {
  const sortert = [...spillereMedRating].sort((a, b) => b.rating - a.rating);
  const maks = Math.max(1, Math.floor(antallBanerMaks) || 1);
  const antallBaner = Math.min(Math.max(1, Math.floor(sortert.length / 2)), maks);
  const minstPerBane = Math.floor(sortert.length / antallBaner);
  const antallMedEkstra = sortert.length % antallBaner;

  const baner = [];
  let neste = 0;
  for (let i = 0; i < antallBaner; i++) {
    const antall = minstPerBane + (i >= antallBaner - antallMedEkstra ? 1 : 0);
    const par = sortert.slice(neste, neste + antall);
    neste += antall;
    baner.push({
      baneNr: i + 1,
      spillerIder: par.map(p => p.spillerId),
    });
  }
  return baner;
}

/**
 * Finner hvilken bane en spiller startet på, gitt et sett med baner fra
 * genererBaner(). Brukes til å regne ut bevegelse (opp/ned) når
 * sluttbane registreres.
 */
export function finnStartBane(baner, spillerId) {
  const bane = baner.find(b => b.spillerIder.includes(spillerId));
  return bane ? bane.baneNr : null;
}

/**
 * Regner ut sluttbane for hver plasserte spiller, i trykkerekkefølge.
 * Banene fylles med like mange spillere som de hadde ved start, og
 * beholder sine egne banenumre -- slik kan sluttbanene aldri havne på en
 * bane som ikke finnes, eller som tilhører en annen aktivitet.
 * @returns {Map<string, number>} spillerId -> baneNr
 */
export function fordelSluttbaner(startBaner, plasseringer) {
  const plasser = (startBaner ?? []).flatMap(b => b.spillerIder.map(() => b.baneNr));
  const siste = plasser[plasser.length - 1] ?? 1;
  return new Map(plasseringer.map((id, i) => [id, plasser[i] ?? siste]));
}
