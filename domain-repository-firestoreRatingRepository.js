// ════════════════════════════════════════════════════════
// firestoreRatingRepository.js — IRatingRepository mot Firestore
//
// Eneste fil i hele appen som skriver rating-data til Firestore.
// ratingService.js kjenner kun kontrakten (se ratingService.js), ikke
// denne implementasjonen -- bytt gjerne ut med en annen database uten
// å røre domenelaget.
// ════════════════════════════════════════════════════════

import {
  db, SAM, doc, getDoc, serverTimestamp, runTransaction, oktDok,
} from './firebase.js';
import { nesteFremgang } from './domain-rating-provisionalPolicy.js';
import { MIN_KATEGORIER_ALLROUND } from './domain-constants.js';
import { leaderboardRef, slaSammenRader } from './domain-repository-leaderboardRepository.js';

function ratingDokId(spillerId, kategori) { return `${spillerId}_${kategori}`; }
function fremgangDokId(spillerId, konkurranse) { return `${spillerId}_${konkurranse}`; }

export function lagFirestoreRatingRepository() {

  async function hentRatingForKategori(spillerId, kategori) {
    const snap = await getDoc(doc(db, SAM.PLAYER_CATEGORY_RATINGS, ratingDokId(spillerId, kategori)));
    return snap.exists() ? snap.data() : null;
  }

  async function hentFremgangForKonkurranse(spillerId, konkurranse) {
    const snap = await getDoc(doc(db, SAM.PLAYER_COMPETITION_PROGRESS, fremgangDokId(spillerId, konkurranse)));
    return snap.exists() ? snap.data() : null;
  }

  /**
   * Lagrer allround for én eller flere spillere i ÉN transaksjon, sammen
   * med allround-leaderboardet. allroundVerdi === null betyr for få
   * kategorier: spilleren tas da ut av leaderboardet, og et ev. eldre
   * playerAllround-dokument står urørt (ingen skjerm leser det lenger).
   * @param {{spillerId:string, allroundVerdi:number|null}[]} oppdateringer
   */
  async function lagreAllroundFlere(oppdateringer, klubbId) {
    if (!oppdateringer.length) return;
    const medVerdi = oppdateringer.filter(o => o.allroundVerdi !== null);
    const lbRef = leaderboardRef(klubbId, 'allround');

    await runTransaction(db, async tx => {
      // Firestore krever at all lesing skjer før første skriving.
      const refs = medVerdi.map(o => doc(db, SAM.PLAYER_ALLROUND, o.spillerId));
      const [lbSnap, ...snaps] = await Promise.all([lbRef, ...refs].map(ref => tx.get(ref)));

      medVerdi.forEach(({ spillerId, allroundVerdi }, i) => {
        const historikk = snaps[i].exists() ? (snaps[i].data().historikk ?? []) : [];
        historikk.push({ dato: new Date().toISOString(), allround: allroundVerdi });
        tx.set(refs[i], { spillerId, allround: allroundVerdi, historikk, oppdatert: serverTimestamp() });
      });

      // Et eksisterende dokument UTEN minKategorier er fra før kravet og må
      // forbli umerket, ellers blir det aldri regnet om (se
      // hentAllroundListe() i ratingService.js).
      const forrige = lbSnap.exists() ? lbSnap.data() : { minKategorier: MIN_KATEGORIER_ALLROUND };
      tx.set(lbRef, {
        ...forrige, klubbId, fane: 'allround',
        rader: slaSammenRader(
          forrige.rader ?? [],
          oppdateringer.map(o => ({ spillerId: o.spillerId, verdi: o.allroundVerdi })),
        ),
        oppdatert: Date.now(),
      });
    });
  }

  async function hentAllroundLeaderboard(klubbId) {
    if (!klubbId) return null;
    const snap = await getDoc(leaderboardRef(klubbId, 'allround'));
    return snap.exists() ? snap.data() : null;
  }

  /** Erstatter hele listen, men kun hvis ingen har endret den siden den ble lest. */
  async function erstattAllroundLeaderboard(klubbId, rader, forrigeOppdatert) {
    const ref = leaderboardRef(klubbId, 'allround');
    await runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists() || (snap.data().oppdatert ?? null) !== forrigeOppdatert) return;
      tx.set(ref, {
        klubbId, fane: 'allround', rader: slaSammenRader([], rader),
        minKategorier: MIN_KATEGORIER_ALLROUND, oppdatert: Date.now(),
      });
    });
  }

  /**
   * Lagrer resultatet av én fullført økt med én eller flere aktiviteter.
   *
   * ALT ELLER INGENTING: arkiv, rating, fremgang og leaderboards skrives i
   * én transaksjon, så en feil underveis etterlater aldri halve økter.
   *
   * TRYGG Å GJENTA: arkivdokumentets id er øktens faste oktId (laget ved
   * øktstart). Finnes dokumentet allerede, er rating for den aktiviteten
   * alt talt -- da hoppes den over, og det lagrede resultatet returneres.
   * Dekker både "Prøv igjen" etter nettfeil og to admin-enheter som
   * trykker "Fullfør" samtidig.
   *
   * @param {object[]} oktResultater -- fra ratingService.beregnOktResultat()
   * @param {string} klubbId -- økten arkiveres i klubber/{klubbId}/sessions
   * @returns {Promise<object[]>} resultatene slik de er lagret
   */
  async function lagreOktResultater(oktResultater, klubbId) {
    if (oktResultater.some(o => !o.oktId)) throw new Error('oktId mangler på øktresultat');

    return runTransaction(db, async tx => {
      // ── Lesing (må komme før all skriving) ──
      const oktSnaps = await Promise.all(oktResultater.map(o => tx.get(oktDok(klubbId, o.oktId))));
      const nye = oktResultater.filter((_, i) => !oktSnaps[i].exists());

      const ratingRefs = nye.map(o => o.resultatPerSpiller.map(
        r => doc(db, SAM.PLAYER_CATEGORY_RATINGS, ratingDokId(r.spillerId, r.kategori)),
      ));
      const kategorier = [...new Set(nye.map(o => o.kategori))];
      const [ratingSnaps, lbSnaps] = await Promise.all([
        Promise.all(ratingRefs.map(refs => Promise.all(refs.map(ref => tx.get(ref))))),
        Promise.all(kategorier.map(k => tx.get(leaderboardRef(klubbId, k)))),
      ]);

      // ── Skriving ──
      nye.forEach((okt, oi) => {
        // spillerIder er denormalisert slik at spillerprofilen kan spørre
        // med array-contains i stedet for å lese alle økter.
        tx.set(oktDok(klubbId, okt.oktId), {
          konkurranse: okt.konkurranse,
          kategori: okt.kategori,
          dato: serverTimestamp(),
          resultatPerSpiller: okt.resultatPerSpiller,
          spillerIder: okt.resultatPerSpiller.map(r => r.spillerId),
        });

        okt.resultatPerSpiller.forEach((r, ri) => {
          const snap = ratingSnaps[oi][ri];
          const historikk = snap.exists() ? (snap.data().historikk ?? []) : [];
          historikk.push({
            dato: new Date().toISOString(),
            eloFor: r.eloFor,
            eloEtter: r.eloEtter,
            sluttBane: r.sluttBane,
            bevegelse: r.bevegelse,
          });
          const nyFremgang = nesteFremgang(r.fremgangFoer);

          tx.set(ratingRefs[oi][ri], {
            spillerId: r.spillerId,
            kategori: r.kategori,
            elo: r.eloEtter,
            status: nyFremgang.status,
            historikk,
          });
          tx.set(doc(db, SAM.PLAYER_COMPETITION_PROGRESS, fremgangDokId(r.spillerId, okt.konkurranse)), {
            spillerId: r.spillerId,
            konkurranse: okt.konkurranse,
            treningsAntall: nyFremgang.treningsAntall,
            status: nyFremgang.status,
          });
        });
      });

      // Ett leaderboard per kategori -- aktiviteter som deler kategori
      // (Volley Reset og Volley Drive) slås sammen til én skriving.
      kategorier.forEach((kategori, i) => {
        const nyeVerdier = nye
          .filter(o => o.kategori === kategori)
          .flatMap(o => o.resultatPerSpiller.map(r => ({ spillerId: r.spillerId, verdi: r.eloEtter })));
        tx.set(leaderboardRef(klubbId, kategori), {
          klubbId, fane: kategori,
          rader: slaSammenRader(lbSnaps[i].exists() ? (lbSnaps[i].data().rader ?? []) : [], nyeVerdier),
          oppdatert: Date.now(),
        });
      });

      return oktResultater.map((okt, i) => {
        if (!oktSnaps[i].exists()) return okt;
        const { konkurranse, kategori, resultatPerSpiller } = oktSnaps[i].data();
        return { oktId: okt.oktId, konkurranse, kategori, resultatPerSpiller };
      });
    });
  }

  return {
    hentRatingForKategori,
    hentFremgangForKonkurranse,
    lagreAllroundFlere,
    hentAllroundLeaderboard,
    erstattAllroundLeaderboard,
    lagreOktResultater,
  };
}
