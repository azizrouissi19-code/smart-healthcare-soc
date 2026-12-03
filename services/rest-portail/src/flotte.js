// =====================================================================
//  Flotte d'ambulances : choix du véhicule le plus proche et position GPS
//  simulée le long d'itinéraires routiers réels (pré-calculés, carte.json).
//  Le temps est accéléré : une mission complète dure DUREE_MISSION_MS.
// =====================================================================
const carte = require('./carte.json');

// Part de la mission consacrée à chaque phase
const PHASES = [['EN_ROUTE', 0.40], ['SUR_PLACE', 0.08], ['TRANSPORT', 0.32], ['RETOUR', 0.20]];

function metres([la1, lo1], [la2, lo2]) {
  const k = Math.PI / 180;
  const x = (lo2 - lo1) * k * Math.cos(((la1 + la2) / 2) * k);
  return Math.hypot(x, (la2 - la1) * k) * 6371000;
}
function pointSur(points, fraction) {
  const longueurs = points.slice(1).map((p, i) => metres(points[i], p));
  let reste = Math.min(Math.max(fraction, 0), 1) * longueurs.reduce((s, l) => s + l, 0);
  for (let i = 0; i < longueurs.length; i++) {
    if (reste <= longueurs[i]) {
      const f = longueurs[i] ? reste / longueurs[i] : 0;
      const [a, b] = [points[i], points[i + 1]];
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    }
    reste -= longueurs[i];
  }
  return points[points.length - 1];
}

function creerFlotte(ambulances, dureeMissionMs) {
  const missions = new Map(); // ambulanceId -> { intervention, debut, trajets }

  function choisir(patientId) {
    const libres = ambulances.filter((a) => a.statut === 'DISPONIBLE');
    return libres.sort((a, b) => carte.trajets[`${a.id}>${patientId}`].duree - carte.trajets[`${b.id}>${patientId}`].duree)[0] || null;
  }
  function trajetsDe(ambulanceId, patientId) {
    const hopitalId = carte.patients[patientId].hopital;
    return {
      hopitalId,
      EN_ROUTE: carte.trajets[`${ambulanceId}>${patientId}`],
      TRANSPORT: carte.trajets[`${patientId}>${hopitalId}`],
      RETOUR: carte.trajets[`${hopitalId}>${ambulanceId}`],
    };
  }
  function engager(amb, intervention) {
    amb.statut = 'EN_MISSION';
    const trajets = trajetsDe(amb.id, intervention.patientId);
    missions.set(amb.id, { intervention, debut: Date.now(), trajets });
    return trajets;
  }
  function liberer(amb) { missions.delete(amb.id); amb.statut = 'DISPONIBLE'; }

  function etat(amb) {
    const base = { ambulanceId: amb.id, immatriculation: amb.immatriculation, type: amb.type, base: amb.base };
    const m = missions.get(amb.id);
    if (!m) return { ...base, phase: 'A_LA_BASE', position: carte.bases[amb.id], interventionId: null, patientId: null };
    let f = (Date.now() - m.debut) / dureeMissionMs;
    let i = 0;
    while (i < PHASES.length - 1 && f >= PHASES[i][1]) { f -= PHASES[i][1]; i++; }
    const phase = PHASES[i][0];
    const avancement = Math.min(f / PHASES[i][1], 1);
    const t = m.trajets[phase];
    const { intervention } = m;
    return {
      ...base, phase, avancement: Math.round(avancement * 1000) / 1000,
      position: t ? pointSur(t.points, avancement) : carte.patients[intervention.patientId].position,
      distanceRestanteM: t ? Math.round(t.distance * (1 - avancement)) : 0,
      minutesRestantes: t ? Math.ceil((t.duree * (1 - avancement)) / 60) : 0,
      interventionId: intervention.id, patientId: intervention.patientId, hopitalId: m.trajets.hopitalId,
    };
  }
  /** Fait avancer le cycle de vie des missions (appelé chaque seconde). */
  function avancer() {
    for (const amb of ambulances) {
      const m = missions.get(amb.id);
      if (!m) continue;
      if (Date.now() - m.debut >= dureeMissionMs) { m.intervention.statut = 'TERMINEE'; liberer(amb); continue; }
      const { phase } = etat(amb);
      m.intervention.statut = phase === 'RETOUR' ? 'TERMINEE' : phase;
    }
  }
  return { carte, choisir, engager, liberer, trajetsDe, avancer, positions: () => ambulances.map(etat), missionDe: (id) => missions.get(id) };
}
module.exports = { creerFlotte, pointSur, metres };
