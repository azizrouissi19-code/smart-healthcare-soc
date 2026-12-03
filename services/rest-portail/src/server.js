// =====================================================================
//  Service 2 - Portail Patient & Prise de Rendez-vous (REST / JSON)
// =====================================================================
const fs = require('fs');
const path = require('path');
const express = require('express');
const YAML = require('yaml');
const swaggerUi = require('swagger-ui-express');
const d = require('./donnees');
const { creerFlotte } = require('./flotte');

const PORT = process.env.PORT || 8002;
const BASE = '/api/v1';
const DUREE_MISSION_MS = Number(process.env.DUREE_MISSION_MS || 120000);

const store = {
  patients: d.patients,
  medecins: d.medecins,
  creneaux: d.genererCreneaux(),
  rendezVous: [],
  ordonnances: d.ordonnances,
  ambulances: d.ambulances,
  interventions: [],
};
const flotte = creerFlotte(store.ambulances, DUREE_MISSION_MS);
let seqRdv = 1; let seqInt = 1;

const app = express();
app.use(express.json());
app.use((req, res, next) => { console.log(new Date().toISOString(), '[REST]', req.method, req.originalUrl); next(); });

const openapi = YAML.parse(fs.readFileSync(path.join(__dirname, '..', 'openapi.yaml'), 'utf8'));
app.get(`${BASE}/openapi.json`, (req, res) => res.json(openapi));
app.use(`${BASE}/docs`, swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'Portail Patient - OpenAPI' }));

// --- Utilitaires -------------------------------------------------------
const erreur = (res, status, message, details) => res.status(status).json({ erreur: { status, message, details } });
const trouver = (liste, id) => liste.find((x) => x.id === id);
const medecin = (id) => trouver(store.medecins, id);
function rdvEnrichi(r) {
  const c = trouver(store.creneaux, r.creneauId);
  const m = medecin(c.medecinId);
  return {
    ...r, date: c.date, heure: c.heure, medecin: m.nom, medecinId: m.id, specialite: m.specialite, etablissement: m.etablissement,
    _links: { self: `${BASE}/rendez-vous/${r.id}`, patient: `${BASE}/patients/${r.patientId}`, creneau: `${BASE}/creneaux/${r.creneauId}` },
  };
}
function exigerPatient(req, res) {
  const p = trouver(store.patients, req.params.id || req.body.patientId);
  if (!p) { erreur(res, 404, `Patient introuvable : ${req.params.id || req.body.patientId}`); return null; }
  return p;
}

// --- Contrôle de propriété --------------------------------------------
// La Gateway transmet X-Patient-Id quand l'appelant est un patient. Sans cet en-tête
// (médecin, orchestrateur), pas de restriction : le service n'est joignable que sur le réseau interne.
const patientAppelant = (req) => req.get('x-patient-id');
function interdit(req, res, patientId) {
  const moi = patientAppelant(req);
  if (!moi || moi === patientId) return false;
  erreur(res, 403, "Cette ressource appartient à un autre patient");
  return true;
}

app.get('/health', (req, res) => res.json({ service: 'rest-portail', statut: 'UP', protocole: 'REST/JSON', rendezVous: store.rendezVous.length }));

// --- Patients (profil) ------------------------------------------------
app.get(`${BASE}/patients`, (req, res) => res.json(store.patients));
app.get(`${BASE}/patients/:id`, (req, res) => {
  const p = exigerPatient(req, res); if (!p) return;
  if (interdit(req, res, p.id)) return;
  res.json({ ...p, _links: { rendezVous: `${BASE}/rendez-vous?patientId=${p.id}`, ordonnances: `${BASE}/ordonnances?patientId=${p.id}` } });
});
const CHAMPS_MODIFIABLES = ['telephone', 'email', 'adresse', 'contactUrgence'];
function majProfil(req, res, complet) {
  const p = exigerPatient(req, res); if (!p) return;
  if (interdit(req, res, p.id)) return;
  const inconnus = Object.keys(req.body).filter((k) => !CHAMPS_MODIFIABLES.includes(k));
  if (inconnus.length) return erreur(res, 400, 'Champs non modifiables', inconnus);
  if (complet) {
    const manquants = CHAMPS_MODIFIABLES.filter((k) => req.body[k] === undefined);
    if (manquants.length) return erreur(res, 400, 'PUT exige tous les champs du profil (utiliser PATCH pour une mise à jour partielle)', manquants);
  }
  if (req.body.email !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(req.body.email)) return erreur(res, 400, 'Adresse e-mail invalide');
  Object.assign(p, req.body);
  res.json(p);
}
app.put(`${BASE}/patients/:id`, (req, res) => majProfil(req, res, true));
app.patch(`${BASE}/patients/:id`, (req, res) => majProfil(req, res, false));

// --- Médecins & créneaux ---------------------------------------------
app.get(`${BASE}/medecins`, (req, res) => {
  const { specialite } = req.query;
  res.json(store.medecins.filter((m) => !specialite || m.specialite === specialite));
});
app.get(`${BASE}/creneaux`, (req, res) => {
  const { specialite, medecinId, date, disponible } = req.query;
  const limite = Math.min(Number(req.query.limite) || 100, 500);
  const liste = store.creneaux
    .filter((c) => !specialite || c.specialite === specialite)
    .filter((c) => !medecinId || c.medecinId === medecinId)
    .filter((c) => !date || c.date === date)
    .filter((c) => disponible === undefined || String(c.disponible) === disponible)
    .slice(0, limite)
    .map((c) => ({ ...c, medecin: medecin(c.medecinId).nom }));
  res.json(liste);
});
app.get(`${BASE}/creneaux/:id`, (req, res) => {
  const c = trouver(store.creneaux, req.params.id);
  if (!c) return erreur(res, 404, 'Créneau introuvable');
  res.json({ ...c, medecin: medecin(c.medecinId).nom });
});

// --- Rendez-vous (CRUD) -------------------------------------------
app.get(`${BASE}/rendez-vous`, (req, res) => {
  const { statut } = req.query;
  const patientId = patientAppelant(req) || req.query.patientId;
  res.json(store.rendezVous
    .filter((r) => !patientId || r.patientId === patientId)
    .filter((r) => !statut || r.statut === statut)
    .map(rdvEnrichi));
});
app.get(`${BASE}/rendez-vous/:id`, (req, res) => {
  const r = trouver(store.rendezVous, req.params.id);
  if (!r) return erreur(res, 404, 'Rendez-vous introuvable');
  if (interdit(req, res, r.patientId)) return;
  res.json(rdvEnrichi(r));
});
function reserver(patientId, creneau, motif, priorite = 'NORMALE', source = 'PORTAIL') {
  creneau.disponible = false;
  const r = { id: `RDV-${String(seqRdv++).padStart(5, '0')}`, patientId, creneauId: creneau.id, motif: motif || '', priorite, statut: 'CONFIRME', source, creeLe: new Date().toISOString() };
  store.rendezVous.push(r);
  return r;
}
app.post(`${BASE}/rendez-vous`, (req, res) => {
  const { patientId, creneauId, motif } = req.body || {};
  if (!patientId || !creneauId) return erreur(res, 400, 'patientId et creneauId sont obligatoires');
  if (interdit(req, res, patientId)) return;
  if (!exigerPatient(req, res)) return;
  const c = trouver(store.creneaux, creneauId);
  if (!c) return erreur(res, 404, 'Créneau introuvable');
  if (!c.disponible) return erreur(res, 409, 'Créneau déjà réservé');
  const r = reserver(patientId, c, motif);
  res.status(201).location(`${BASE}/rendez-vous/${r.id}`).json(rdvEnrichi(r));
});
app.put(`${BASE}/rendez-vous/:id`, (req, res) => {
  const r = trouver(store.rendezVous, req.params.id);
  if (!r) return erreur(res, 404, 'Rendez-vous introuvable');
  if (interdit(req, res, r.patientId)) return;
  if (r.statut === 'ANNULE') return erreur(res, 409, 'Rendez-vous annulé : modification impossible');
  const { creneauId, motif } = req.body || {};
  if (creneauId && creneauId !== r.creneauId) {
    const nouveau = trouver(store.creneaux, creneauId);
    if (!nouveau) return erreur(res, 404, 'Nouveau créneau introuvable');
    if (!nouveau.disponible) return erreur(res, 409, 'Nouveau créneau déjà réservé');
    trouver(store.creneaux, r.creneauId).disponible = true;
    nouveau.disponible = false;
    r.creneauId = creneauId;
  }
  if (motif !== undefined) r.motif = motif;
  r.modifieLe = new Date().toISOString();
  res.json(rdvEnrichi(r));
});
app.delete(`${BASE}/rendez-vous/:id`, (req, res) => {
  const r = trouver(store.rendezVous, req.params.id);
  if (!r) return erreur(res, 404, 'Rendez-vous introuvable');
  if (interdit(req, res, r.patientId)) return;
  if (r.statut !== 'ANNULE') { r.statut = 'ANNULE'; trouver(store.creneaux, r.creneauId).disponible = true; }
  res.status(204).end();
});

// Réservation automatique du premier créneau disponible (utilisée par l'orchestrateur)
app.post(`${BASE}/rendez-vous/urgence`, (req, res) => {
  if (patientAppelant(req)) return erreur(res, 403, "Réservation d'urgence réservée à l'orchestrateur et aux soignants");
  const { patientId, specialite = 'URGENCES', motif } = req.body || {};
  if (!patientId) return erreur(res, 400, 'patientId obligatoire');
  if (!exigerPatient(req, res)) return;
  const maintenant = new Date();
  const candidats = store.creneaux
    .filter((c) => c.disponible && c.specialite === specialite)
    .filter((c) => new Date(`${c.date}T${c.heure}:00`) > maintenant)
    .sort((a, b) => `${a.date}${a.heure}`.localeCompare(`${b.date}${b.heure}`));
  if (!candidats.length) return erreur(res, 409, `Aucun créneau disponible en ${specialite}`);
  const r = reserver(patientId, candidats[0], motif || 'Consultation urgente suite à alerte télésurveillance', 'URGENTE', 'ORCHESTRATEUR');
  res.status(201).location(`${BASE}/rendez-vous/${r.id}`).json(rdvEnrichi(r));
});

// --- Ordonnances -----------------------------------------------------
app.get(`${BASE}/ordonnances`, (req, res) => {
  const { statut } = req.query;
  const patientId = patientAppelant(req) || req.query.patientId;
  res.json(store.ordonnances
    .filter((o) => !patientId || o.patientId === patientId)
    .filter((o) => !statut || o.statut === statut)
    .map((o) => ({ ...o, medecin: medecin(o.medecinId).nom })));
});
app.get(`${BASE}/ordonnances/:id`, (req, res) => {
  const o = trouver(store.ordonnances, req.params.id);
  if (!o) return erreur(res, 404, 'Ordonnance introuvable');
  if (interdit(req, res, o.patientId)) return;
  res.json({ ...o, medecin: medecin(o.medecinId).nom });
});

// --- Ambulances & interventions --------------------------------------
app.get(`${BASE}/ambulances`, (req, res) => res.json(store.ambulances));
// Données de la carte : bases, hôpitaux, domiciles ; ?reseau=true ajoute les routes (fond de carte hors ligne)
app.get(`${BASE}/carte`, (req, res) => {
  const { bases, hopitaux, patients, trajets } = flotte.carte;
  res.json({
    bases, hopitaux, patients, dureeMissionMs: DUREE_MISSION_MS,
    ...(req.query.reseau === 'true' ? { reseau: Object.values(trajets).map((t) => t.points) } : {}),
  });
});
app.get(`${BASE}/ambulances/positions`, (req, res) => res.json(flotte.positions()));
// Flux temps réel (Server-Sent Events) : une position par véhicule et par seconde
const abonnesPositions = new Set();
app.get(`${BASE}/ambulances/flux`, (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write(`event: positions\ndata: ${JSON.stringify(flotte.positions())}\n\n`);
  abonnesPositions.add(res);
  req.on('close', () => abonnesPositions.delete(res));
});
setInterval(() => {
  flotte.avancer();
  if (!abonnesPositions.size) return;
  const msg = `event: positions\ndata: ${JSON.stringify(flotte.positions())}\n\n`;
  for (const res of abonnesPositions) res.write(msg);
}, 1000);
app.get(`${BASE}/interventions-ambulance/:id/itineraire`, (req, res) => {
  const i = trouver(store.interventions, req.params.id);
  if (!i) return erreur(res, 404, 'Intervention introuvable');
  const t = flotte.trajetsDe(i.ambulanceId, i.patientId);
  res.json({ interventionId: i.id, hopitalId: t.hopitalId, versPatient: t.EN_ROUTE, versHopital: t.TRANSPORT, retourBase: t.RETOUR });
});
app.get(`${BASE}/interventions-ambulance`, (req, res) => {
  const { patientId } = req.query;
  res.json(store.interventions.filter((i) => !patientId || i.patientId === patientId));
});
app.get(`${BASE}/interventions-ambulance/:id`, (req, res) => {
  const i = trouver(store.interventions, req.params.id);
  if (!i) return erreur(res, 404, 'Intervention introuvable');
  res.json(i);
});
app.post(`${BASE}/interventions-ambulance`, (req, res) => {
  const { patientId, motif, gravite = 'CRITIQUE' } = req.body || {};
  if (!patientId) return erreur(res, 400, 'patientId obligatoire');
  const p = exigerPatient(req, res); if (!p) return;
  const amb = flotte.choisir(patientId); // la plus proche par la route
  if (!amb) return erreur(res, 409, 'Aucune ambulance disponible');
  const trajets = flotte.trajetsDe(amb.id, patientId);
  const intervention = {
    id: `INT-${String(seqInt++).padStart(5, '0')}`, patientId, adresse: p.adresse, motif: motif || 'Urgence télésurveillance', gravite,
    ambulanceId: amb.id, immatriculation: amb.immatriculation, typeAmbulance: amb.type,
    hopital: flotte.carte.hopitaux[trajets.hopitalId].nom, distanceMetres: trajets.EN_ROUTE.distance,
    delaiEstimeMinutes: Math.ceil(trajets.EN_ROUTE.duree / 60), statut: 'EN_ROUTE', creeLe: new Date().toISOString(),
  };
  store.interventions.push(intervention);
  flotte.engager(amb, intervention);
  res.status(201).location(`${BASE}/interventions-ambulance/${intervention.id}`).json(intervention);
});
app.patch(`${BASE}/interventions-ambulance/:id`, (req, res) => {
  const i = trouver(store.interventions, req.params.id);
  if (!i) return erreur(res, 404, 'Intervention introuvable');
  const statuts = ['EN_ROUTE', 'SUR_PLACE', 'TRANSPORT', 'TERMINEE', 'ANNULEE'];
  if (!statuts.includes(req.body.statut)) return erreur(res, 400, `statut doit être l'un de : ${statuts.join(', ')}`);
  i.statut = req.body.statut;
  if (['TERMINEE', 'ANNULEE'].includes(i.statut)) {
    const m = flotte.missionDe(i.ambulanceId);
    if (m && m.intervention === i) flotte.liberer(trouver(store.ambulances, i.ambulanceId));
  }
  res.json(i);
});

app.use((req, res) => erreur(res, 404, `Ressource inexistante : ${req.method} ${req.originalUrl}`));
app.use((err, req, res, next) => erreur(res, err.status || 500, err.type === 'entity.parse.failed' ? 'JSON invalide' : err.message));

app.listen(PORT, () => console.log(`[REST] Portail patient à l'écoute : http://localhost:${PORT}${BASE} (docs : ${BASE}/docs)`));
