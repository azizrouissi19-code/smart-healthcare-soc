// =====================================================================
//  Service 4 - Télémétrie médicale & alertes urgence temps réel (gRPC)
// =====================================================================
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const { analyser, ORDRE_GRAVITE } = require('./seuils');

const PORT = process.env.GRPC_PORT || 50051;
const PROTO_PATH = process.env.PROTO_PATH || path.join(__dirname, '..', '..', '..', 'proto', 'telemetrie.proto');
const ANTI_REBOND_MS = Number(process.env.ANTI_REBOND_MS || 30000); // même alerte non répétée pendant 30 s

const definition = protoLoader.loadSync(PROTO_PATH, {
  keepCase: true, longs: Number, enums: String, defaults: true, oneofs: true,
});
const pkg = grpc.loadPackageDefinition(definition).smarthealth.telemetrie;

// --- État en mémoire -------------------------------------------------
const bus = new EventEmitter();
bus.setMaxListeners(100);
const dernieresMesures = new Map();   // patient_id -> MesureBiometrique
const alertes = [];                    // historique borné
const dernierDeclenchement = new Map(); // `${patient}:${type}` -> ms
let compteurMesures = 0;

function log(...a) { console.log(new Date().toISOString(), '[gRPC]', ...a); }

/**
 * Traite une mesure : mémorise, diffuse, analyse les seuils, émet les alertes.
 * `forcer` ignore l'anti-rebond (injection manuelle explicite).
 * Retourne { anomalies, nouvelles } : anomalies détectées / alertes réellement émises.
 */
function traiterMesure(mesure, { forcer = false } = {}) {
  const recu = Date.now();
  if (!mesure.horodatage) mesure.horodatage = recu;
  compteurMesures++;
  dernieresMesures.set(mesure.patient_id, mesure);
  bus.emit('evenement', { mesure });

  const nouvelles = [];
  const anomalies = analyser(mesure);
  for (const a of anomalies) {
    const cle = `${mesure.patient_id}:${a.type}`;
    const precedent = dernierDeclenchement.get(cle) || 0;
    if (!forcer && recu - precedent < ANTI_REBOND_MS) continue; // anti-rebond
    dernierDeclenchement.set(cle, recu);
    const alerte = {
      id: 'ALR-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
      patient_id: mesure.patient_id,
      type: a.type,
      gravite: a.gravite,
      message: a.message,
      horodatage: Date.now(),
      mesure,
      latence_detection_ms: Math.max(0, Date.now() - mesure.horodatage),
    };
    alertes.unshift(alerte);
    if (alertes.length > 500) alertes.pop();
    nouvelles.push(alerte);
    log(`ALERTE ${alerte.gravite} ${alerte.type} patient=${alerte.patient_id} (${alerte.latence_detection_ms} ms)`);
    bus.emit('evenement', { alerte });
  }
  return { anomalies, nouvelles };
}

// --- Implémentation des RPC -----------------------------------------
const implementation = {
  EnvoyerMesures(call, callback) {
    let recues = 0; let declenchees = 0; let capteur = '?';
    call.on('data', (mesure) => {
      capteur = mesure.capteur_id || capteur;
      recues++;
      declenchees += traiterMesure(mesure).nouvelles.length;
    });
    call.on('end', () => {
      log(`flux capteur ${capteur} terminé (${recues} mesures)`);
      callback(null, { mesures_recues: recues, alertes_declenchees: declenchees, message: 'Flux clôturé' });
    });
    call.on('error', () => {});
  },

  SurveillerFlux(call) {
    const filtre = call.request || {};
    const ids = new Set(filtre.patient_ids || []);
    const graviteMin = ORDRE_GRAVITE[filtre.gravite_min || 'INFO'];
    log(`nouvel abonné au flux (alertes_seulement=${filtre.alertes_seulement}, patients=${ids.size || 'tous'})`);

    const ecouteur = (evt) => {
      const pid = evt.mesure ? evt.mesure.patient_id : evt.alerte.patient_id;
      if (ids.size && !ids.has(pid)) return;
      if (evt.mesure && filtre.alertes_seulement) return;
      if (evt.alerte && ORDRE_GRAVITE[evt.alerte.gravite] < graviteMin) return;
      call.write(evt);
    };
    bus.on('evenement', ecouteur);
    const fin = () => bus.off('evenement', ecouteur);
    call.on('cancelled', fin);
    call.on('close', fin);
    call.on('error', fin);
  },

  DerniereMesure(call, callback) {
    const m = dernieresMesures.get(call.request.patient_id);
    if (!m) return callback({ code: grpc.status.NOT_FOUND, message: `Aucune mesure pour ${call.request.patient_id}` });
    callback(null, m);
  },

  InjecterMesure(call, callback) {
    const mesure = { ...call.request };
    if (!mesure.patient_id) return callback({ code: grpc.status.INVALID_ARGUMENT, message: 'patient_id obligatoire' });
    mesure.capteur_id = mesure.capteur_id || 'INJECTION-MANUELLE';
    const { anomalies, nouvelles } = traiterMesure(mesure, { forcer: true });
    callback(null, { normale: anomalies.length === 0, alertes: nouvelles });
  },

  ListerAlertes(call, callback) {
    const pid = call.request.patient_id;
    callback(null, { alertes: alertes.filter((a) => !pid || a.patient_id === pid).slice(0, 50) });
  },
};

const server = new grpc.Server();
server.addService(pkg.TelemetrieMedicale.service, implementation);
server.bindAsync(`0.0.0.0:${PORT}`, grpc.ServerCredentials.createInsecure(), (err, port) => {
  if (err) { console.error(err); process.exit(1); }
  log(`Service TelemetrieMedicale à l'écoute sur le port ${port}`);
});

setInterval(() => log(`statistiques : ${compteurMesures} mesures, ${alertes.length} alertes, ${dernieresMesures.size} patients actifs`), 60000);
process.on('SIGTERM', () => server.tryShutdown(() => process.exit(0)));
