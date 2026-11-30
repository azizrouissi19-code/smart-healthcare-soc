// =====================================================================
//  Orchestrateur (intégrateur) : s'abonne au flux gRPC d'alertes et
//  pilote le workflow métier à travers les services SOAP, REST, GraphQL.
// =====================================================================
const express = require('express');
const crypto = require('crypto');
const { telemetrie, appelGraphQL, CFG } = require('./clients');
const { executerWorkflow } = require('./workflow');

const PORT = process.env.PORT || 8004;
const FENETRE_REGROUPEMENT_MS = Number(process.env.FENETRE_REGROUPEMENT_MS || 120000);
const SYNCHRO_CONSTANTES_MS = Number(process.env.SYNCHRO_CONSTANTES_MS || 5000);

const executions = [];             // plus récente en premier
const derniereExecParPatient = new Map();
const derniereSynchro = new Map();
const abonnesSSE = new Set();
const stats = { mesuresRecues: 0, alertesRecues: 0, workflowsDeclenches: 0, alertesRegroupees: 0 };

const log = (...a) => console.log(new Date().toISOString(), '[ORCH]', ...a);

function diffuser(type, donnees) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(donnees)}\n\n`;
  for (const res of abonnesSSE) res.write(msg);
}

function notifier(exec) {
  if (!executions.includes(exec)) { executions.unshift(exec); if (executions.length > 200) executions.pop(); }
  diffuser('execution', exec);
}

async function lancerWorkflow(alerte, { forcer = false } = {}) {
  const precedente = derniereExecParPatient.get(alerte.patient_id);
  if (!forcer && precedente && Date.now() - precedente < FENETRE_REGROUPEMENT_MS) {
    stats.alertesRegroupees++;
    log(`alerte ${alerte.type} de ${alerte.patient_id} regroupée avec l'intervention en cours`);
    return null;
  }
  derniereExecParPatient.set(alerte.patient_id, Date.now());
  stats.workflowsDeclenches++;
  log(`workflow déclenché pour ${alerte.patient_id} (${alerte.type})`);
  const exec = await executerWorkflow(alerte, notifier);
  log(`workflow ${exec.id} ${exec.statut} en ${exec.dureeTotaleMs} ms`);
  return exec;
}

// ---------- Synchronisation vers le tableau de bord GraphQL ----------
const M_CONSTANTE = `mutation($p: ID!, $c: ConstanteInput!) { enregistrerConstantes(patientId: $p, constante: $c) { horodatage } }`;
const M_ALERTE = `mutation($p: ID!, $a: AlerteInput!) { enregistrerAlerte(patientId: $p, alerte: $a) { id } }`;

function synchroniserMesure(m) {
  const derniere = derniereSynchro.get(m.patient_id) || 0;
  if (Date.now() - derniere < SYNCHRO_CONSTANTES_MS) return;
  derniereSynchro.set(m.patient_id, Date.now());
  appelGraphQL(M_CONSTANTE, {
    p: m.patient_id,
    c: {
      horodatage: new Date(m.horodatage).toISOString(), frequenceCardiaque: m.frequence_cardiaque, spo2: m.spo2, temperature: m.temperature,
      tensionSystolique: m.tension_systolique, tensionDiastolique: m.tension_diastolique, frequenceRespiratoire: m.frequence_respiratoire,
    },
  }).catch((e) => log('synchro constantes impossible :', e.message));
}

async function traiterAlerte(a) {
  stats.alertesRecues++;
  diffuser('alerte', a);
  try {
    await appelGraphQL(M_ALERTE, { p: a.patient_id, a: { id: a.id, type: a.type, gravite: a.gravite, message: a.message, horodatage: new Date(a.horodatage).toISOString() } });
  } catch (e) { log('enregistrement alerte GraphQL impossible :', e.message); }
  if (a.gravite === 'CRITIQUE') lancerWorkflow(a).catch((e) => log('erreur workflow', e.message));
}

// ---------- Abonnement gRPC (server streaming) avec reconnexion ----------
function sAbonner() {
  log(`abonnement au flux gRPC ${CFG.grpc}`);
  const flux = telemetrie.SurveillerFlux({ patient_ids: [], alertes_seulement: false, gravite_min: 'ATTENTION' });
  flux.on('data', (evt) => {
    if (evt.mesure) { stats.mesuresRecues++; synchroniserMesure(evt.mesure); }
    if (evt.alerte) traiterAlerte(evt.alerte);
  });
  const relancer = (raison) => { log(`flux gRPC interrompu (${raison}), reconnexion dans 3 s`); flux.removeAllListeners(); setTimeout(sAbonner, 3000); };
  flux.on('error', (e) => relancer(e.code === 14 ? 'service indisponible' : e.message));
  flux.on('end', () => relancer('fin de flux'));
}

// ---------- API HTTP ----------
const app = express();
app.use(express.json());

app.get('/health', (req, res) => res.json({ service: 'orchestrateur', statut: 'UP', ...stats, executions: executions.length }));
app.get('/statistiques', (req, res) => {
  const finies = executions.filter((e) => e.dureeTotaleMs);
  res.json({
    ...stats,
    parStatut: executions.reduce((acc, e) => ({ ...acc, [e.statut]: (acc[e.statut] || 0) + 1 }), {}),
    dureeMoyenneMs: finies.length ? Math.round(finies.reduce((s, e) => s + e.dureeTotaleMs, 0) / finies.length) : 0,
  });
});
app.get('/executions', (req, res) => {
  const limite = Math.min(Number(req.query.limite) || 50, 200);
  res.json(executions.filter((e) => !req.query.patientId || e.patientId === req.query.patientId).slice(0, limite));
});
app.get('/executions/:id', (req, res) => {
  const e = executions.find((x) => x.id === req.params.id);
  if (!e) return res.status(404).json({ erreur: { status: 404, message: 'Exécution introuvable' } });
  res.json(e);
});
// Déclenchement manuel (tests) : simule une alerte critique sans passer par un capteur
app.post('/workflow/declencher', async (req, res) => {
  const { patientId, type = 'CHUTE', message } = req.body || {};
  if (!patientId) return res.status(400).json({ erreur: { status: 400, message: 'patientId obligatoire' } });
  const alerte = {
    id: 'ALR-MAN-' + crypto.randomBytes(3).toString('hex').toUpperCase(), patient_id: patientId, type, gravite: 'CRITIQUE',
    message: message || `Déclenchement manuel (${type})`, horodatage: Date.now(), latence_detection_ms: 0,
  };
  await appelGraphQL(M_ALERTE, { p: patientId, a: { id: alerte.id, type, gravite: 'CRITIQUE', message: alerte.message } }).catch(() => {});
  const exec = await lancerWorkflow(alerte, { forcer: true });
  res.status(201).json(exec);
});
// Flux Server-Sent Events : progression des workflows en temps réel
app.get('/evenements', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write(`event: bonjour\ndata: ${JSON.stringify({ executions: executions.length })}\n\n`);
  abonnesSSE.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(ping); abonnesSSE.delete(res); });
});

app.listen(PORT, () => {
  log(`Orchestrateur à l'écoute : http://localhost:${PORT}`);
  sAbonner();
});
