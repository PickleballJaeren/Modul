// ════════════════════════════════════════════════════════
// ratingService.js — orkestrerer hele rating-flyten
//
// Tar imot ALLE avhengigheter som parametre (dependency injection).
// Kjenner ikke til Firestore eller DOM -- kun til kontraktene under.
// Dette er stedet du bytter en algoritme senere: lag en ny fil som
// følger samme kontrakt som pairwiseAverageElo.js og send den inn her.
//
// Repository-kontrakt (IRatingRepository) forventet av denne servicen:
//   hentRatingForKategori(spillerId, kategori)        -> { elo, historikk } | null
//   hentFremgangForKonkurranse(spillerId, konkurranse) -> { treningsAntall, status } | null
//   lagreOktResultater(oktResultater, klubbId)         -> Promise<oktResultat[]>
//     Alt eller ingenting, og trygg å gjenta: en økt som allerede er lagret
//     (samme oktId) telles ikke på nytt, og det LAGREDE resultatet returneres.
//   lagreAllroundFlere(oppdateringer, klubbId)         -> Promise<void>
//     der oppdateringer = {spillerId, allroundVerdi: number|null}[]
//   hentAllroundLeaderboard(klubbId)                   -> dokumentdata | null
//   erstattAllroundLeaderboard(klubbId, rader, forrigeOppdatert) -> Promise<void>
// ════════════════════════════════════════════════════════

import {
  STARTRATING, kategoriForKonkurranse, ALLE_KATEGORIER, MIN_KATEGORIER_ALLROUND,
} from './domain-constants.js';

export function lagRatingService({
  algoritme,            // pairwiseAverageElo.beregnRatingEndringer
  provisionalPolicy,    // provisionalPolicy.js
  baneStrategi,         // courtAssignment.js
  allroundKalkulator,   // allroundCalculator.js
  repository,           // IRatingRepository
}) {

  async function hentRatingForSpillere(spillerIder, kategori) {
    const par = await Promise.all(spillerIder.map(async id => {
      const rating = await repository.hentRatingForKategori(id, kategori);
      return { spillerId: id, rating: rating?.elo ?? STARTRATING };
    }));
    return par;
  }

  /**
   * Steg 1: genererer baneoppsett før en økt, basert på gjeldende rating i
   * kategorien. antallBaner er valgfri (standard: så mange som trengs).
   */
  async function genererBaner(konkurranse, deltakerIder, antallBaner) {
    const kategori = kategoriForKonkurranse(konkurranse);
    const spillereMedRating = await hentRatingForSpillere(deltakerIder, kategori);
    return baneStrategi.genererBaner(spillereMedRating, antallBaner);
  }

  /**
   * Steg 2: ren beregning, ingen lagring. Gitt sluttbaner (etter at admin
   * har registrert dem) regnes rating-endringer og bevegelse ut.
   * @param {string} konkurranse
   * @param {Array<{baneNr:number, spillerIder:string[]}>} startBaner
   * @param {Map<string, number>} sluttbaner  -- spillerId -> baneNr
   * @param {string} oktId -- øktens faste id, gjør lagringen trygg å gjenta
   */
  async function beregnOktResultat(konkurranse, startBaner, sluttbaner, oktId) {
    const kategori = kategoriForKonkurranse(konkurranse);
    const spillerIder = [...sluttbaner.keys()];

    const naavaerendeElo = new Map();
    const kFaktorer = new Map();
    const fremgangPerSpiller = new Map();

    // Hent rating + fremgang for ALLE spillere parallelt -- uavhengige
    // nettverkskall. Ved 28 spillere er dette forskjellen på ~56
    // sekvensielle rundturer og noen få parallelle bølger.
    await Promise.all(spillerIder.map(async id => {
      const [rating, fremgang] = await Promise.all([
        repository.hentRatingForKategori(id, kategori),
        repository.hentFremgangForKonkurranse(id, konkurranse),
      ]);
      naavaerendeElo.set(id, rating?.elo ?? STARTRATING);
      fremgangPerSpiller.set(id, fremgang ?? { treningsAntall: 0, status: 'provisional' });
      kFaktorer.set(id, provisionalPolicy.hentKFaktor(fremgang));
    }));

    const endringer = algoritme({ sluttbaner, naavaerendeElo, kFaktorer });

    const startBaneForSpiller = id => {
      const bane = startBaner.find(b => b.spillerIder.includes(id));
      return bane ? bane.baneNr : sluttbaner.get(id); // ny spiller uten startbane: ingen bevegelse
    };

    const resultatPerSpiller = spillerIder.map(id => {
      const startBaneNr = startBaneForSpiller(id);
      const sluttBaneNr = sluttbaner.get(id);
      return {
        spillerId: id,
        kategori,
        eloFor: naavaerendeElo.get(id),
        delta: endringer.get(id) ?? 0,
        eloEtter: naavaerendeElo.get(id) + (endringer.get(id) ?? 0),
        startBane: startBaneNr,
        sluttBane: sluttBaneNr,
        bevegelse: startBaneNr - sluttBaneNr, // positivt = flyttet opp (lavere banenr)
        fremgangFoer: fremgangPerSpiller.get(id),
      };
    });

    return { oktId, konkurranse, kategori, resultatPerSpiller };
  }

  /** Ren beregning (ingen lagring). null når spilleren har for få kategorier. */
  async function beregnAllroundVerdi(spillerId) {
    const ratingerPerKategori = {};

    // De 4 kategoriene er uavhengige lesinger -- hent parallelt i stedet
    // for én og én.
    const ratinger = await Promise.all(
      ALLE_KATEGORIER.map(kategori =>
        repository.hentRatingForKategori(spillerId, kategori).then(rating => ({ kategori, rating })),
      ),
    );
    const ratingerPerKategoriUtfylt = ratinger.reduce((acc, { kategori, rating }) => {
      if (rating) acc[kategori] = rating.elo;
      return acc;
    }, ratingerPerKategori);

    return allroundKalkulator.beregnAllround(ratingerPerKategoriUtfylt);
  }

  /**
   * Steg 3: lagrer én eller flere aktiviteter fra samme økt, og oppdaterer
   * allround for alle deltakerne. Trygg å kalle på nytt etter en feil: det
   * som allerede er lagret telles ikke igjen, og allround regnes alltid ut
   * fra gjeldende kategori-ratinger.
   * @returns {Promise<object[]>} resultatene slik de faktisk er lagret
   */
  async function fullforOkter(oktResultater, klubbId) {
    const lagrede = await repository.lagreOktResultater(oktResultater, klubbId);

    const beroerteSpillere = [...new Set(lagrede.flatMap(o => o.resultatPerSpiller.map(r => r.spillerId)))];
    const verdier = await Promise.all(beroerteSpillere.map(beregnAllroundVerdi));
    await repository.lagreAllroundFlere(
      beroerteSpillere.map((spillerId, i) => ({ spillerId, allroundVerdi: verdier[i] })),
      klubbId,
    );
    return lagrede;
  }

  /** Som fullforOkter(), for én aktivitet. */
  async function fullforOkt(oktResultat, klubbId) {
    const [lagret] = await fullforOkter([oktResultat], klubbId);
    return lagret;
  }

  /**
   * Allround-listen for en klubb. Lister laget før kravet om minst
   * MIN_KATEGORIER_ALLROUND kategorier mangler merket minKategorier, og
   * regnes da ut på nytt fra kategori-ratingene ÉN gang -- ingen manuell
   * migrering nødvendig.
   */
  async function hentAllroundListe(klubbId, spillerIder) {
    const dok = await repository.hentAllroundLeaderboard(klubbId);
    if (!dok) return [];
    const gamle = dok.rader ?? [];
    if (dok.minKategorier === MIN_KATEGORIER_ALLROUND) return gamle;

    const ider = [...new Set([...gamle.map(r => r.spillerId), ...spillerIder])];
    const verdier = await Promise.all(ider.map(beregnAllroundVerdi));
    const rader = ider
      .map((spillerId, i) => ({ spillerId, verdi: verdier[i] }))
      .filter(r => r.verdi !== null)
      .sort((a, b) => b.verdi - a.verdi);
    try {
      await repository.erstattAllroundLeaderboard(klubbId, rader, dok.oppdatert ?? null);
    } catch (e) {
      console.warn('[ratingService] Kunne ikke lagre oppdatert allround-liste:', e?.message);
    }
    return rader;
  }

  /**
   * Regner ut og lagrer allround-rating for ÉN spiller på nytt --
   * brukt av enkeltstående kall (f.eks. manuell rating-redigering, som
   * berører kun én spiller). @param {string} klubbId
   */
  async function oppdaterAllround(spillerId, klubbId) {
    const allround = await beregnAllroundVerdi(spillerId);
    await repository.lagreAllroundFlere([{ spillerId, allroundVerdi: allround }], klubbId);
    return allround;
  }

  return { genererBaner, beregnOktResultat, fullforOkt, fullforOkter, oppdaterAllround, hentAllroundListe };
}
