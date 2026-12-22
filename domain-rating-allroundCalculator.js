// ════════════════════════════════════════════════════════
// allroundCalculator.js — IAllroundCalculator-implementasjon
//
// Allround = rått gjennomsnitt av spillerens rating i de kategoriene
// hen har spilt, forutsatt minst MIN_KATEGORIER_ALLROUND kategorier.
// Uten kravet ville en spesialist som bare spiller sin beste øvelse
// ligget foran spillere som er gode i alt. (Tidligere versjon brukte z-score mot populasjonen
// av etablerte spillere per kategori -- byttet ut etter ønske om en
// enklere, lettere-å-forstå verdi. Ingen populasjonsstatistikk trengs
// lenger, siden gjennomsnittet regnes direkte på Elo-skalaen.)
//
// Kontrakt (IAllroundCalculator):
//   beregnAllround(ratingerPerKategori) -> number | null (for få kategorier)
// der ratingerPerKategori = { kategori: rating, ... } -- kun
// kategoriene spilleren faktisk har en rating i.
// ════════════════════════════════════════════════════════

import { MIN_KATEGORIER_ALLROUND } from './domain-constants.js';

export function beregnAllround(ratingerPerKategori) {
  const verdier = Object.values(ratingerPerKategori);
  if (verdier.length < MIN_KATEGORIER_ALLROUND) return null;
  const snitt = verdier.reduce((s, v) => s + v, 0) / verdier.length;
  return Math.round(snitt);
}
