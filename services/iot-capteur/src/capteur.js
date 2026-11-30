// =====================================================================
//  Capteur IoT virtuel : simule des dispositifs portés par des patients
//  à domicile et envoie leurs mesures en flux continu (client streaming gRPC).
//
//  Usage : node src/capteur.js                       (tous les patients)
//          node src/capteur.js --incident P003 CHUTE  (une mesure critique puis sortie)
// =====================================================================
const path = require('path');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');

const CIBLE = process.env.GRPC_TARGET || 'localhost:50051';
const PROTO_PATH = process.env.PROTO_PATH || path.join(__dirname, '..', '..', '..', 'proto', 'telemetrie.proto');
const PERIODE_MS = Number(process.env.PERIODE_MS || 1000);
const INCIDENT_AUTO_SEC = Number(process.env.INCIDENT_AUTO_SEC || 0); // 0 = désactivé

const def = protoLoader.loadSync(PROTO_PATH, { keepCase: true, longs: Number, enums: String, defaults: true, oneofs: true });
const pkg = grpc.loadPackageDefinition(def).smarthealth.telemetrie;
const client = new pkg.TelemetrieMedicale(CIBLE, grpc.credentials.createInsecure());

// Profil physiologique de base de chaque patient suivi à domicile
const PATIENTS = [
  { id: 'P001', capteur: 'ECG-PATCH-001', fc: 78, spo2: 96, t: 36.8, sys: 145, dia: 88, fr: 16 },
  { id: 'P002', capteur: 'BRACELET-002', fc: 72, spo2: 98, t: 36.7, sys: 130, dia: 82, fr: 15 },
  { id: 'P003', capteur: 'MEDAILLON-003', fc: 68, spo2: 95, t: 36.5, sys: 125, dia: 78, fr: 17 },
  { id: 'P004', capteur: 'OXYMETRE-004', fc: 84, spo2: 93, t: 36.9, sys: 120, dia: 75, fr: 20 },
  { id: 'P005', capteur: 'ECG-PATCH-005', fc: 88, spo2: 97, t: 36.6, sys: 138, dia: 85, fr: 16 },
  { id: 'P006', capteur: 'BRACELET-006', fc: 70, spo2: 99, t: 36.7, sys: 115, dia: 72, fr: 14 },
];

// Scénarios d'incident (valeurs qui dépassent les seuils critiques)
const INCIDENTS = {
  ARRET_CARDIAQUE: { frequence_cardiaque: 18, spo2: 82, frequence_respiratoire: 6 },
  TACHYCARDIE: { frequence_cardiaque: 172 },
  BRADYCARDIE: { frequence_cardiaque: 35 },
  DESATURATION: { spo2: 84, frequence_respiratoire: 26 },
  DETRESSE_RESPIRATOIRE: { frequence_respiratoire: 36, spo2: 89 },
  HYPERTHERMIE: { temperature: 40.4 },
  HYPERTENSION: { tension_systolique: 192, tension_diastolique: 112 },
  CHUTE: { acceleration_g: 3.6, frequence_cardiaque: 104 },
};

const bruit = (amp) => (Math.random() - 0.5) * 2 * amp;

function mesureNormale(p, t) {
  // légère variation sinusoïdale + bruit pour un signal réaliste
  const onde = Math.sin(t / 15000 + p.fc);
  return {
    patient_id: p.id,
    capteur_id: p.capteur,
    horodatage: Date.now(),
    frequence_cardiaque: Math.round(p.fc + 4 * onde + bruit(3)),
    spo2: Math.min(100, Math.round(p.spo2 + bruit(1))),
    temperature: +(p.t + bruit(0.15)).toFixed(1),
    tension_systolique: Math.round(p.sys + bruit(4)),
    tension_diastolique: Math.round(p.dia + bruit(3)),
    frequence_respiratoire: Math.round(p.fr + bruit(1.5)),
    acceleration_g: +(1 + Math.abs(bruit(0.15))).toFixed(2),
  };
}

function demarrerFlux(p) {
  // Flux client-streaming avec reconnexion automatique si le serveur redémarre
  const etat = { appel: null, incidentForce: null, arrete: false };
  const ouvrir = () => {
    etat.appel = client.EnvoyerMesures((err, res) => {
      if (etat.arrete) return;
      if (err) {
        console.error(`[${p.id}] flux interrompu (${err.details || err.message}), reconnexion dans 2 s`);
        setTimeout(() => { if (!etat.arrete) ouvrir(); }, 2000);
      } else console.log(`[${p.id}] accusé :`, res);
    });
    etat.appel.on('error', () => {});
  };
  ouvrir();
  const timer = setInterval(() => {
    let m = mesureNormale(p, Date.now());
    if (etat.incidentForce) { m = { ...m, ...INCIDENTS[etat.incidentForce] }; etat.incidentForce = null; }
    try { etat.appel.write(m); } catch { /* flux en cours de reconnexion */ }
  }, PERIODE_MS);
  return {
    stop: () => { etat.arrete = true; clearInterval(timer); etat.appel.end(); },
    declencher: (type) => { etat.incidentForce = type; },
  };
}

function modeIncident(patientId, type) {
  if (!INCIDENTS[type]) { console.error('Incident inconnu. Choix :', Object.keys(INCIDENTS).join(', ')); process.exit(1); }
  const p = PATIENTS.find((x) => x.id === patientId) || { ...PATIENTS[0], id: patientId, capteur: 'TEST' };
  const m = { ...mesureNormale(p, Date.now()), ...INCIDENTS[type] };
  client.InjecterMesure(m, (err, res) => {
    if (err) { console.error(err.message); process.exit(1); }
    console.log(JSON.stringify(res, null, 2));
    process.exit(0);
  });
}

function attendreServeur(cb) {
  client.waitForReady(Date.now() + 5000, (err) => {
    if (err) { console.log(`Serveur gRPC ${CIBLE} indisponible, nouvelle tentative...`); return setTimeout(() => attendreServeur(cb), 2000); }
    cb();
  });
}

const args = process.argv.slice(2);
if (args[0] === '--incident') {
  attendreServeur(() => modeIncident(args[1] || 'P001', (args[2] || 'CHUTE').toUpperCase()));
} else {
  attendreServeur(() => {
    console.log(`Capteurs IoT connectés à ${CIBLE} : ${PATIENTS.map((p) => p.id).join(', ')} (période ${PERIODE_MS} ms)`);
    let flux = PATIENTS.map(demarrerFlux);
    // Les flux client-streaming sont renouvelés toutes les 5 minutes (accusé de réception périodique)
    setInterval(() => { flux.forEach((f) => f.stop()); flux = PATIENTS.map(demarrerFlux); }, 5 * 60 * 1000);
    if (INCIDENT_AUTO_SEC > 0) {
      setInterval(() => {
        const i = Math.floor(Math.random() * flux.length);
        const types = Object.keys(INCIDENTS);
        const type = types[Math.floor(Math.random() * types.length)];
        console.log(`Incident automatique ${type} sur ${PATIENTS[i].id}`);
        flux[i].declencher(type);
      }, INCIDENT_AUTO_SEC * 1000);
    }
  });
}
