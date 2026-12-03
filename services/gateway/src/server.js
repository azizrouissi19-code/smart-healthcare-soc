// =====================================================================
//  API Gateway : point d'entrée unique de la plateforme.
//   - authentification JWT et contrôle d'accès par rôle
//   - routage (reverse proxy) vers SOAP, REST, GraphQL, orchestrateur
//   - passerelle gRPC -> HTTP/SSE pour le navigateur (qui ne parle pas gRPC natif)
//   - journalisation, identifiant de requête, limitation de débit, santé agrégée
// =====================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { createProxyMiddleware } = require('http-proxy-middleware');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');

const PORT = process.env.PORT || 8080;
const RACINE = process.env.RACINE_PROJET || path.join(__dirname, '..', '..', '..');
const SECRET = process.env.JWT_SECRET || 'smarthealth-jwt-secret-demo';
const SERVICES = {
  soap: process.env.SOAP_URL || 'http://localhost:8001',
  rest: process.env.REST_URL || 'http://localhost:8002',
  graphql: process.env.GRAPHQL_URL || 'http://localhost:8003',
  orchestrateur: process.env.ORCH_URL || 'http://localhost:8004',
  grpc: process.env.GRPC_TARGET || 'localhost:50051',
};

// ---------- Utilisateurs de démonstration (mots de passe hachés SHA-256 + sel) ----------
const hacher = (mdp, sel) => crypto.createHash('sha256').update(sel + mdp).digest('hex');
const UTILISATEURS = [
  { identifiant: 'dr.benali', nom: 'Dr. Sami Ben Ali', role: 'MEDECIN', mdp: 'medecin123' },
  { identifiant: 'inf.saidi', nom: 'Inès Saïdi (infirmière)', role: 'MEDECIN', mdp: 'infirmier123' },
  { identifiant: 'admin', nom: 'Administrateur', role: 'ADMIN', mdp: 'admin123' },
  { identifiant: 'P001', nom: 'Ahmed Trabelsi', role: 'PATIENT', patientId: 'P001', mdp: 'patient123' },
  { identifiant: 'P003', nom: 'Mohamed Gharbi', role: 'PATIENT', patientId: 'P003', mdp: 'patient123' },
].map((u) => { const sel = crypto.randomBytes(8).toString('hex'); const { mdp, ...r } = u; return { ...r, sel, hash: hacher(mdp, sel) }; });

// ---------- Client gRPC ----------
const def = protoLoader.loadSync(path.join(RACINE, 'proto', 'telemetrie.proto'), { keepCase: true, longs: Number, enums: String, defaults: true, oneofs: true });
const telemetrie = new (grpc.loadPackageDefinition(def).smarthealth.telemetrie.TelemetrieMedicale)(SERVICES.grpc, grpc.credentials.createInsecure());
const deadline = (ms = 3000) => ({ deadline: Date.now() + ms });

const app = express();
app.disable('x-powered-by');
app.use(cors({ exposedHeaders: ['X-Request-Id', 'Location'] }));

// Journalisation + identifiant de corrélation
app.use((req, res, next) => {
  const id = req.headers['x-request-id'] || crypto.randomBytes(6).toString('hex');
  req.headers['x-request-id'] = id;
  res.setHeader('X-Request-Id', id);
  res.setHeader('X-Gateway', 'smarthealth-gateway');
  const t0 = Date.now();
  res.on('finish', () => console.log(new Date().toISOString(), '[GW]', req.method, req.originalUrl.split('?')[0], res.statusCode, `${Date.now() - t0}ms`, id));
  next();
});

// Limitation de débit (hors flux temps réel)
app.use(['/api', '/graphql', '/soap'], rateLimit({
  windowMs: 60 * 1000, limit: Number(process.env.RATE_LIMIT || 600), standardHeaders: 'draft-7', legacyHeaders: false,
  skip: (req) => req.path.endsWith('/flux') || req.path.endsWith('/evenements'),
  message: { erreur: { status: 429, message: 'Trop de requêtes, réessayez plus tard' } },
}));

// ---------- Authentification ----------
const erreur = (res, status, message) => res.status(status).json({ erreur: { status, message } });

app.post('/auth/login', express.json(), (req, res) => {
  const { identifiant, motDePasse } = req.body || {};
  const u = UTILISATEURS.find((x) => x.identifiant === identifiant);
  if (!u || hacher(motDePasse || '', u.sel) !== u.hash) return erreur(res, 401, 'Identifiants invalides');
  const profil = { sub: u.identifiant, nom: u.nom, role: u.role, patientId: u.patientId };
  const token = jwt.sign(profil, SECRET, { expiresIn: '8h' });
  res.json({ token, utilisateur: profil, expireDans: 8 * 3600 });
});

function authentifier(req, res, next) {
  const entete = req.headers.authorization || '';
  const token = entete.startsWith('Bearer ') ? entete.slice(7) : req.query.token; // ?token= pour EventSource
  if (!token) return erreur(res, 401, 'Jeton manquant (en-tête Authorization: Bearer <jwt>)');
  try {
    req.utilisateur = jwt.verify(token, SECRET);
    req.headers['x-utilisateur'] = `${req.utilisateur.sub}:${req.utilisateur.role}`;
    // Identité du patient transmise aux services ; toute valeur envoyée par le client est écartée
    delete req.headers['x-patient-id'];
    if (req.utilisateur.role === 'PATIENT') req.headers['x-patient-id'] = req.utilisateur.patientId;
    next();
  } catch (e) { return erreur(res, 401, 'Jeton invalide ou expiré'); }
}
const roles = (...autorises) => (req, res, next) => (autorises.includes(req.utilisateur.role) ? next() : erreur(res, 403, `Accès réservé aux rôles : ${autorises.join(', ')}`));

app.get('/auth/moi', authentifier, (req, res) => res.json(req.utilisateur));

// Un patient n'accède qu'à ses propres données du portail
function restreindrePatient(req, res, next) {
  const u = req.utilisateur;
  if (u.role !== 'PATIENT') return next();
  const p = req.path;
  const autorise = /^\/(creneaux|medecins)(\/|$)/.test(p)
    || p === `/patients/${u.patientId}`
    || /^\/(rendez-vous|ordonnances)(\/|$)/.test(p);
  if (!autorise) return erreur(res, 403, 'Ressource non accessible à un patient');
  if (/^\/(rendez-vous|ordonnances)\/?$/.test(p) && req.method === 'GET') {
    // filtre imposé : uniquement ses rendez-vous / ordonnances
    const url = new URL(req.originalUrl, 'http://x');
    url.searchParams.set('patientId', u.patientId);
    url.searchParams.delete('token');
    req.url = req.path + url.search;
  }
  next();
}

// ---------- Routage vers les microservices ----------
const proxy = (cible, reecriture) => createProxyMiddleware({
  target: cible, changeOrigin: true, pathRewrite: reecriture, proxyTimeout: 15000,
  on: { error: (err, req, res) => { if (!res.headersSent) erreur(res, 502, `Service indisponible : ${err.code || err.message}`); else res.end(); } }, // flux coupé : le navigateur se reconnecte
});

// Contrats publics (WSDL, OpenAPI, SDL, proto)
const CONTRATS = {
  'telemetrie.proto': ['proto', 'telemetrie.proto'],
  'dossier-patient.wsdl': ['services', 'soap-dossier', 'wsdl', 'dossier-patient.wsdl'],
  'schema.graphql': ['services', 'graphql-dashboard', 'schema.graphql'],
  'openapi.yaml': ['services', 'rest-portail', 'openapi.yaml'],
};
app.get('/docs', (req, res) => res.json({
  contrats: Object.keys(CONTRATS).map((f) => `/docs/${f}`),
  swaggerUI: '/api/portail/docs/',
  wsdl: '/soap/dossier?wsdl',
}));
app.get('/docs/:fichier', (req, res) => {
  const c = CONTRATS[req.params.fichier];
  if (!c) return erreur(res, 404, 'Contrat inconnu');
  res.type('text/plain; charset=utf-8').send(fs.readFileSync(path.join(RACINE, ...c), 'utf8'));
});

// Swagger UI et WSDL accessibles sans jeton (documentation)
app.use('/api/portail/docs', proxy(SERVICES.rest, (p) => `/api/v1/docs${p}`));
app.get('/soap/dossier', (req, res, next) => (req.query.wsdl !== undefined ? next() : erreur(res, 405, 'Utiliser POST (SOAP) ou ?wsdl')),
  proxy(SERVICES.soap, () => '/ws/dossier?wsdl'));

app.use('/api/portail', authentifier, restreindrePatient, proxy(SERVICES.rest, (p) => `/api/v1${p}`));
app.use('/soap/dossier', authentifier, roles('MEDECIN', 'ADMIN'), proxy(SERVICES.soap, (p) => `/ws/dossier${p === '/' ? '' : p}`));
app.use('/graphql', authentifier, roles('MEDECIN', 'ADMIN'), proxy(SERVICES.graphql, () => '/graphql'));
app.use('/api/orchestrateur', authentifier, roles('MEDECIN', 'ADMIN'), proxy(SERVICES.orchestrateur, (p) => p));

// ---------- Passerelle gRPC -> HTTP (télémétrie) ----------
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
const grpcVersHttp = (err) => ({ 5: 404, 3: 400, 14: 503, 4: 504 }[err.code] || 500);
const tele = express.Router();
tele.use(authentifier, roles('MEDECIN', 'ADMIN'));

// Flux temps réel (server streaming gRPC relayé en Server-Sent Events)
tele.get('/flux', (req, res) => {
  const filtre = {
    patient_ids: req.query.patients ? String(req.query.patients).split(',') : [],
    alertes_seulement: req.query.alertesSeulement === 'true',
    gravite_min: req.query.graviteMin || 'INFO',
  };
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const appel = telemetrie.SurveillerFlux(filtre);
  appel.on('data', (evt) => res.write(`event: ${evt.mesure ? 'mesure' : 'alerte'}\ndata: ${JSON.stringify(evt.mesure || evt.alerte)}\n\n`));
  appel.on('error', (e) => { if (e.code !== grpc.status.CANCELLED) res.write(`event: erreur\ndata: ${JSON.stringify({ message: e.details || e.message })}\n\n`); res.end(); });
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(ping); appel.cancel(); });
});

tele.get('/incidents', (req, res) => res.json(Object.keys(INCIDENTS)));
tele.get('/patients/:id/derniere', (req, res) => telemetrie.DerniereMesure({ patient_id: req.params.id }, deadline(), (err, m) => (err ? erreur(res, grpcVersHttp(err), err.details) : res.json(m))));
tele.get('/alertes', (req, res) => telemetrie.ListerAlertes({ patient_id: req.query.patientId || '' }, deadline(), (err, r) => (err ? erreur(res, grpcVersHttp(err), err.details) : res.json(r.alertes))));
tele.post('/injecter', express.json(), (req, res) => {
  const { patientId, incident, mesure } = req.body || {};
  if (!patientId) return erreur(res, 400, 'patientId obligatoire');
  if (incident && !INCIDENTS[incident]) return erreur(res, 400, `incident inconnu (${Object.keys(INCIDENTS).join(', ')})`);
  telemetrie.DerniereMesure({ patient_id: patientId }, deadline(), (err, base) => {
    const reference = err ? { frequence_cardiaque: 75, spo2: 97, temperature: 36.8, tension_systolique: 125, tension_diastolique: 80, frequence_respiratoire: 16, acceleration_g: 1 } : base;
    const m = { ...reference, ...(mesure || {}), ...(INCIDENTS[incident] || {}), patient_id: patientId, capteur_id: 'SIMULATION-WEB', horodatage: Date.now() };
    telemetrie.InjecterMesure(m, deadline(), (e2, r) => (e2 ? erreur(res, grpcVersHttp(e2), e2.details) : res.status(201).json({ mesure: m, ...r })));
  });
});
app.use('/api/telemetrie', tele);

// ---------- Santé agrégée ----------
app.get('/health', async (req, res) => {
  const verifierHttp = async (nom, url) => {
    const t0 = Date.now();
    try { const r = await fetch(url, { signal: AbortSignal.timeout(2000) }); return { nom, statut: r.ok ? 'UP' : 'DOWN', latenceMs: Date.now() - t0 }; } catch { return { nom, statut: 'DOWN', latenceMs: Date.now() - t0 }; }
  };
  const verifierGrpc = () => new Promise((ok) => {
    const t0 = Date.now();
    telemetrie.ListerAlertes({ patient_id: '' }, deadline(2000), (err) => ok({ nom: 'grpc-telemetrie', statut: err ? 'DOWN' : 'UP', latenceMs: Date.now() - t0 }));
  });
  const services = await Promise.all([
    verifierHttp('soap-dossier', `${SERVICES.soap}/health`),
    verifierHttp('rest-portail', `${SERVICES.rest}/health`),
    verifierHttp('graphql-dashboard', `${SERVICES.graphql}/health`),
    verifierGrpc(),
    verifierHttp('orchestrateur', `${SERVICES.orchestrateur}/health`),
  ]);
  const global = services.every((s) => s.statut === 'UP') ? 'UP' : 'DEGRADE';
  res.status(global === 'UP' ? 200 : 503).json({ gateway: 'UP', global, services, horodatage: new Date().toISOString() });
});

app.get('/', (req, res) => res.json({
  plateforme: 'Smart Healthcare - API Gateway',
  routes: {
    'POST /auth/login': 'Authentification (JWT)',
    '/api/portail/*': 'REST - Portail patient & rendez-vous',
    '/soap/dossier': 'SOAP - Dossier patient & CNAM (WSDL : ?wsdl)',
    '/graphql': 'GraphQL - Tableau de bord médical',
    '/api/telemetrie/*': 'gRPC (passerelle HTTP/SSE) - Télémétrie & alertes',
    '/api/orchestrateur/*': 'Orchestrateur du workflow d\'urgence',
    '/health': 'Santé de tous les services',
    '/docs': 'Contrats (OpenAPI, WSDL, SDL, proto)',
  },
}));

app.use((req, res) => erreur(res, 404, `Route inconnue : ${req.method} ${req.path}`));

app.listen(PORT, () => console.log(`[GW] API Gateway à l'écoute : http://localhost:${PORT}`));
