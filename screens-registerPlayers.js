// ════════════════════════════════════════════════════════
// registerPlayers.js — navneoppslag brukt av øktskjermene.
// Selve spillervalget skjer i screens-treningsspor.js ("Ny økt").
// ════════════════════════════════════════════════════════

import { navnFor } from './state.js';

/** Slår opp visningsnavn for en spillerId. */
export function hentSpillerNavn(spillerId) {
  return navnFor(spillerId);
}
