// =====================================================================
//  Client web Smart Healthcare — consomme les 4 services via l'API Gateway
//  REST (fetch JSON) · SOAP (enveloppes XML) · GraphQL (requêtes) · gRPC (via SSE)
// =====================================================================
const GW = (window.SMART_CONFIG || {}).GATEWAY_URL || 'http://localhost:8080';

const etat = {
  token: sessionStorage.getItem('jwt'),
  utilisateur: JSON.parse(sessionStorage.getItem('utilisateur') || 'null'),
  vue: null,
  patients: [],                 // référentiel (REST)
  tele: {},                     // patientId -> { derniere, historique: [], gravite }
  alertes: [],                  // flux temps réel
  executions: new Map(),        // id -> exécution du workflow
  sseTele: null,
  sseOrch: null,
};

// ---------- Utilitaires ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const heure = (t) => new Date(typeof t === 'number' ? t : Date.parse(t)).toLocaleTimeString('fr-FR');
const dateFr = (t) => new Date(t).toLocaleDateString('fr-FR');
const badge = (v, txt) => `<span class="badge ${esc(v)}">${esc(txt ?? v)}</span>`;
const proto = (p) => `<span class="proto ${esc(p)}">${esc(p)}</span>`;
const tnd = (x) => `${Number(x).toFixed(3)} TND`;
const nomPatient = (id) => { const p = etat.patients.find((x) => x.id === id); return p ? `${p.prenom} ${p.nom}` : id; };
const LIBELLES = { CARDIOLOGIE: 'Cardiologie', ENDOCRINOLOGIE: 'Endocrinologie', GERIATRIE: 'Gériatrie', PNEUMOLOGIE: 'Pneumologie', NEUROLOGIE: 'Neurologie', MEDECINE_INTERNE: 'Médecine interne', URGENCES: 'Urgences' };

function toast(message, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = message;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), type === 'CRITIQUE' ? 8000 : 4500);
}

async function api(chemin, { methode = 'GET', corps, entetes = {}, brut = false } = {}) {
  const h = { ...entetes };
  if (etat.token) h.Authorization = `Bearer ${etat.token}`;
  if (corps !== undefined && !brut) h['Content-Type'] = 'application/json';
  const res = await fetch(GW + chemin, { method: methode, headers: h, body: corps === undefined ? undefined : brut ? corps : JSON.stringify(corps) });
  if (res.status === 401 && etat.token) { deconnexion(); throw new Error('Session expirée'); }
  if (res.status === 204) return null;
  const texte = await res.text();
  if (brut) return { status: res.status, texte };
  const data = texte ? JSON.parse(texte) : null;
  if (!res.ok) throw new Error((data && data.erreur && data.erreur.message) || `HTTP ${res.status}`);
  return data;
}
async function gql(query, variables) {
  const r = await api('/graphql', { methode: 'POST', corps: { query, variables } });
  if (r.errors) throw new Error(r.errors.map((e) => e.message).join(' ; '));
  return r.data;
}
async function soap(operation, corpsXml) {
  const requete = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:d="http://smarthealth.tn/dossier">
  <soapenv:Header/>
  <soapenv:Body>
    <d:${operation}Request>${corpsXml}</d:${operation}Request>
  </soapenv:Body>
</soapenv:Envelope>`;
  const { status, texte } = await api('/soap/dossier', { methode: 'POST', corps: requete, brut: true, entetes: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"http://smarthealth.tn/dossier/${operation}"` } });
  const doc = new DOMParser().parseFromString(texte, 'text/xml');
  const faute = doc.getElementsByTagNameNS('*', 'faultstring')[0];
  return { requete, reponse: texte, doc, status, faute: faute ? faute.textContent : null };
}
const xv = (el, nom) => { const n = el.getElementsByTagNameNS('*', nom)[0]; return n ? n.textContent : ''; };
const xall = (el, nom) => [...el.getElementsByTagNameNS('*', nom)];

function joliXml(xml) {
  let indent = 0;
  const lignes = xml.replace(/>\s*</g, '><').replace(/></g, '>\n<').split('\n');
  return lignes.map((l) => {
    if (/^<\//.test(l)) indent = Math.max(0, indent - 1);
    const out = '  '.repeat(indent) + l;
    if (/^<[^!?/][^>]*[^/]>$/.test(l) && !/<\/[^>]+>$/.test(l)) indent++;
    return out;
  }).join('\n');
}
const xmlColore = (xml) => esc(joliXml(xml)).replace(/(&lt;\/?[\w:.-]+)/g, '<span class="tag">$1</span>').replace(/&gt;([^&\n]+)&lt;/g, '&gt;<span class="val">$1</span>&lt;');

// ---------- Authentification ----------
async function connexion(identifiant, motDePasse) {
  const r = await fetch(`${GW}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifiant, motDePasse }) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.erreur ? data.erreur.message : 'Connexion impossible');
  etat.token = data.token; etat.utilisateur = data.utilisateur;
  sessionStorage.setItem('jwt', data.token);
  sessionStorage.setItem('utilisateur', JSON.stringify(data.utilisateur));
}
function deconnexion() {
  sessionStorage.clear();
  etat.token = null; etat.utilisateur = null;
  if (etat.sseTele) etat.sseTele.close();
  if (etat.sseOrch) etat.sseOrch.close();
  if (window.fermerCarte) fermerCarte();
  $('#application').hidden = true; $('#ecran-connexion').hidden = false;
}

// ---------- Navigation ----------
const VUES = [
  { id: 'ensemble', titre: "Vue d'ensemble", roles: ['MEDECIN', 'ADMIN'] },
  { id: 'telemetrie', titre: 'Télémétrie temps réel', proto: 'gRPC', roles: ['MEDECIN', 'ADMIN'] },
  { id: 'dashboard', titre: 'Tableau de bord médical', proto: 'GraphQL', roles: ['MEDECIN', 'ADMIN'] },
  { id: 'orchestration', titre: 'Orchestration des urgences', proto: 'Workflow', roles: ['MEDECIN', 'ADMIN'] },
  { id: 'carte', titre: 'Carte des urgences', proto: 'REST', roles: ['MEDECIN', 'ADMIN'] },
  { id: 'portail', titre: 'Portail patient', proto: 'REST', roles: ['MEDECIN', 'ADMIN', 'PATIENT'] },
  { id: 'assurance', titre: 'Dossier & assurance CNAM', proto: 'SOAP', roles: ['MEDECIN', 'ADMIN'] },
  { id: 'architecture', titre: 'Architecture & API', roles: ['MEDECIN', 'ADMIN', 'PATIENT'] },
];
function construireNavigation() {
  const vues = VUES.filter((v) => v.roles.includes(etat.utilisateur.role));
  $('#navigation').innerHTML = vues.map((v) => `<button data-vue="${v.id}">${esc(v.titre)}${v.proto && v.proto !== 'Workflow' ? proto(v.proto) : ''}</button>`).join('');
  $$('#navigation button').forEach((b) => b.addEventListener('click', () => afficher(b.dataset.vue)));
  return vues;
}
function afficher(id) {
  if (window.fermerCarte) fermerCarte();
  etat.vue = id;
  $$('#navigation button').forEach((b) => b.classList.toggle('actif', b.dataset.vue === id));
  $('#titre-vue').textContent = VUES.find((v) => v.id === id).titre;
  $('#contenu').innerHTML = '<p class="vide">Chargement…</p>';
  history.replaceState(null, '', `#${id}`);
  vues[id]().catch((e) => { $('#contenu').innerHTML = `<div class="carte"><p class="erreur">${esc(e.message)}</p></div>`; });
}

async function demarrerApplication() {
  $('#ecran-connexion').hidden = true; $('#application').hidden = false;
  $('#nom-utilisateur').innerHTML = `${esc(etat.utilisateur.nom)} ${badge('', etat.utilisateur.role)}`;
  const vuesPermises = construireNavigation();
  surveillerSante();
  if (etat.utilisateur.role !== 'PATIENT') {
    etat.patients = await api('/api/portail/patients').catch(() => []);
    ouvrirFluxTelemetrie();
    ouvrirFluxOrchestrateur();
    api('/api/orchestrateur/executions?limite=30').then((l) => l.reverse().forEach((e) => etat.executions.set(e.id, e))).catch(() => {});
  } else {
    $('#flux-etat').hidden = true;
  }
  const demandee = location.hash.slice(1);
  afficher(vuesPermises.some((v) => v.id === demandee) ? demandee : vuesPermises[0].id);
}

// ---------- Santé des services ----------
async function surveillerSante() {
  const maj = async () => {
    try {
      const r = await fetch(`${GW}/health`).then((x) => x.json());
      $('#sante-services').innerHTML = `<div><b>Microservices</b></div>` + [{ nom: 'gateway', statut: 'UP' }, ...r.services]
        .map((s) => `<div><span class="point ${s.statut === 'UP' ? 'up' : 'down'}"></span>${esc(s.nom)}</div>`).join('');
    } catch { $('#sante-services').innerHTML = '<div><span class="point down"></span>Gateway injoignable</div>'; }
  };
  maj();
  clearInterval(surveillerSante.t);
  surveillerSante.t = setInterval(maj, 15000);
}

// ---------- Flux temps réel : gRPC (server streaming) relayé en SSE par la Gateway ----------
function ouvrirFluxTelemetrie() {
  if (etat.sseTele) etat.sseTele.close();
  const es = new EventSource(`${GW}/api/telemetrie/flux?token=${encodeURIComponent(etat.token)}`);
  etat.sseTele = es;
  es.onopen = () => $('#flux-etat').classList.add('actif');
  es.onerror = () => $('#flux-etat').classList.remove('actif');
  es.addEventListener('mesure', (e) => {
    const m = JSON.parse(e.data);
    const t = etat.tele[m.patient_id] || (etat.tele[m.patient_id] = { historique: [], gravite: '' });
    t.derniere = m;
    t.historique.push(m.frequence_cardiaque);
    if (t.historique.length > 90) t.historique.shift();
    if (etat.vue === 'telemetrie') majCartePatient(m.patient_id);
  });
  es.addEventListener('alerte', (e) => {
    const a = JSON.parse(e.data);
    etat.alertes.unshift(a);
    if (etat.alertes.length > 100) etat.alertes.pop();
    const t = etat.tele[a.patient_id] || (etat.tele[a.patient_id] = { historique: [], gravite: '' });
    t.gravite = a.gravite;
    clearTimeout(t.timer);
    t.timer = setTimeout(() => { t.gravite = ''; if (etat.vue === 'telemetrie') majCartePatient(a.patient_id); }, 20000);
    if (a.gravite === 'CRITIQUE') toast(`<b>${esc(a.type)}</b> — ${esc(nomPatient(a.patient_id))}<br><span class="muted">${esc(a.message)}</span>`, 'CRITIQUE');
    if (etat.vue === 'telemetrie') { majCartePatient(a.patient_id); majFluxAlertes(); }
    if (etat.vue === 'ensemble') majFluxAlertes();
  });
}
function ouvrirFluxOrchestrateur() {
  if (etat.sseOrch) etat.sseOrch.close();
  const es = new EventSource(`${GW}/api/orchestrateur/evenements?token=${encodeURIComponent(etat.token)}`);
  etat.sseOrch = es;
  es.addEventListener('execution', (e) => {
    const x = JSON.parse(e.data);
    const nouvelle = !etat.executions.has(x.id);
    etat.executions.set(x.id, x);
    if (x.fin && x.statut !== 'EN_COURS') {
      if (!majExecutions.notifiees) majExecutions.notifiees = new Set();
      if (!majExecutions.notifiees.has(x.id)) {
        majExecutions.notifiees.add(x.id);
        toast(`Workflow <b>${esc(x.id)}</b> ${badge(x.statut)}<br><span class="muted">${esc(nomPatient(x.patientId))} — ${x.etapes.length} étapes en ${x.dureeTotaleMs} ms</span>`);
      }
    }
    if (etat.vue === 'orchestration') majExecutions(nouvelle);
    if (etat.vue === 'ensemble' && x.fin) majDernieresInterventions();
  });
}

// =====================================================================
//  VUES
// =====================================================================
const vues = {};

// ---------- Vue d'ensemble ----------
vues.ensemble = async () => {
  const { statistiques: s } = await gql(`{ statistiques { totalPatients patientsSuivisADomicile alertesDerniereHeure alertesCritiquesDerniereHeure interventionsOuvertes parNiveauRisque { cle nombre } parService { cle nombre } } }`);
  const so = await api('/api/orchestrateur/statistiques').catch(() => ({}));
  const risques = ['CRITIQUE', 'ELEVE', 'MOYEN', 'FAIBLE'].map((k) => ({ cle: k, nombre: (s.parNiveauRisque.find((x) => x.cle === k) || {}).nombre || 0 }));
  $('#contenu').innerHTML = `
    <div class="grille g4">
      <div class="carte kpi"><div class="libelle">Patients suivis</div><div class="valeur">${s.totalPatients}</div><div class="muted">${s.patientsSuivisADomicile} à domicile (capteurs IoT)</div></div>
      <div class="carte kpi alerte"><div class="libelle">Alertes critiques (1 h)</div><div class="valeur">${s.alertesCritiquesDerniereHeure}</div><div class="muted">${s.alertesDerniereHeure} alertes au total</div></div>
      <div class="carte kpi"><div class="libelle">Interventions ouvertes</div><div class="valeur">${s.interventionsOuvertes}</div><div class="muted">fiches consolidées (GraphQL)</div></div>
      <div class="carte kpi"><div class="libelle">Workflows exécutés</div><div class="valeur">${so.workflowsDeclenches ?? '–'}</div><div class="muted">durée moyenne ${so.dureeMoyenneMs ?? '–'} ms</div></div>
    </div>
    <div class="grille g2">
      <div class="carte"><div class="carte-entete"><h2>Alertes en temps réel ${proto('gRPC')}</h2><span class="muted">flux SurveillerFlux</span></div><div class="flux" id="flux-alertes"></div></div>
      <div class="carte"><div class="carte-entete"><h2>Dernières interventions ${proto('GraphQL')}</h2><button class="btn btn-petit" onclick="afficher('orchestration')">Orchestration →</button></div><div id="dernieres-interventions"></div></div>
    </div>
    <div class="grille g2">
      <div class="carte"><h2>Patients par niveau de risque</h2><div class="barres" style="margin-top:12px">${barres(risques)}</div></div>
      <div class="carte"><h2>Patients par service</h2><div class="barres" style="margin-top:12px">${barres(s.parService.map((x) => ({ ...x, cle: LIBELLES[x.cle] || x.cle })))}</div></div>
    </div>`;
  majFluxAlertes();
  majDernieresInterventions();
};
function barres(items) {
  const max = Math.max(1, ...items.map((i) => i.nombre));
  return items.map((i) => `<div class="barre"><span>${esc(i.cle)}</span><span class="piste"><i style="width:${(i.nombre / max) * 100}%"></i></span><span class="muted">${i.nombre}</span></div>`).join('');
}
function majFluxAlertes() {
  const el = $('#flux-alertes'); if (!el) return;
  el.innerHTML = etat.alertes.length ? etat.alertes.slice(0, 30).map((a) => `
    <div class="evt ${a.gravite}"><time>${heure(a.horodatage)}</time>
      <div><b>${esc(nomPatient(a.patient_id))}</b> <span class="muted">${esc(a.patient_id)}</span><br>${esc(a.message)}</div>
      ${badge(a.gravite)}</div>`).join('') : '<p class="vide">Aucune alerte depuis l\'ouverture de la session.<br>Déclenchez un incident depuis « Télémétrie temps réel ».</p>';
}
async function majDernieresInterventions() {
  const el = $('#dernieres-interventions'); if (!el) return;
  const { fichesIntervention } = await gql(`{ fichesIntervention(limite: 6) { id statut creeLe dureeTotaleMs patient { nomComplet } alerte { type } ambulance { ambulanceId } } }`);
  el.innerHTML = fichesIntervention.length ? `<table class="tableau"><thead><tr><th>Fiche</th><th>Patient</th><th>Alerte</th><th>Ambulance</th><th>Durée</th></tr></thead><tbody>${fichesIntervention.map((f) => `
    <tr><td><code>${esc(f.id)}</code><br><span class="muted">${heure(f.creeLe)}</span></td><td>${esc(f.patient.nomComplet)}</td><td>${f.alerte ? badge('CRITIQUE', f.alerte.type) : '–'}</td><td>${f.ambulance ? esc(f.ambulance.ambulanceId) : '–'}</td><td>${f.dureeTotaleMs} ms</td></tr>`).join('')}</tbody></table>`
    : '<p class="vide">Aucune intervention pour le moment.</p>';
}

// ---------- Télémétrie (gRPC) ----------
const SUIVIS = ['P001', 'P002', 'P003', 'P004', 'P005', 'P006'];
vues.telemetrie = async () => {
  const incidents = await api('/api/telemetrie/incidents');
  $('#contenu').innerHTML = `
    <div class="carte">
      <div class="carte-entete"><h2>Simulateur d'incident ${proto('gRPC')}</h2><span class="muted">rpc InjecterMesure — déclenche la détection de seuil puis le workflow d'urgence</span></div>
      <form class="ligne" id="form-incident">
        <label>Patient<select name="patientId">${SUIVIS.map((id) => `<option value="${id}">${id} — ${esc(nomPatient(id))}</option>`).join('')}</select></label>
        <label>Incident<select name="incident">${incidents.map((i) => `<option ${i === 'ARRET_CARDIAQUE' ? 'selected' : ''}>${i}</option>`).join('')}</select></label>
        <button class="btn btn-danger" type="submit">Injecter la mesure critique</button>
      </form>
    </div>
    <div class="grille g-auto" id="cartes-patients">${SUIVIS.map((id) => `<div class="carte patient-tele" id="tele-${id}"></div>`).join('')}</div>
    <div class="carte"><div class="carte-entete"><h2>Journal des alertes</h2><span class="muted">anti-rebond 30 s par patient et par type</span></div><div class="flux" id="flux-alertes"></div></div>`;
  SUIVIS.forEach(majCartePatient);
  majFluxAlertes();
  $('#form-incident').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      const r = await api('/api/telemetrie/injecter', { methode: 'POST', corps: f });
      if (!r.alertes.length) toast(r.normale ? 'Mesure normale : aucune alerte' : 'Anomalie déjà signalée récemment');
    } catch (err) { toast(esc(err.message), 'erreur'); }
    btn.disabled = false;
  });
};
function majCartePatient(id) {
  const el = $(`#tele-${id}`); if (!el) return;
  const t = etat.tele[id] || { historique: [] };
  const m = t.derniere;
  el.className = `carte patient-tele ${t.gravite || ''}`;
  const hors = (cond) => (cond ? 'hors' : '');
  el.innerHTML = `
    <div class="carte-entete" style="margin-bottom:0"><div><b>${esc(nomPatient(id))}</b> <span class="muted">${id}</span></div>${t.gravite ? badge(t.gravite) : m ? badge('OK', 'stable') : badge('', 'en attente')}</div>
    ${m ? `<div class="constantes">
      <div class="${hors(m.frequence_cardiaque > 120 || m.frequence_cardiaque < 50)}"><span>FC bpm</span><b>${m.frequence_cardiaque}</b></div>
      <div class="${hors(m.spo2 < 92)}"><span>SpO2 %</span><b>${m.spo2}</b></div>
      <div class="${hors(m.temperature >= 38.5)}"><span>Temp °C</span><b>${m.temperature.toFixed(1)}</b></div>
      <div class="${hors(m.tension_systolique >= 160)}"><span>TA mmHg</span><b>${m.tension_systolique}/${m.tension_diastolique}</b></div>
      <div class="${hors(m.frequence_respiratoire > 30 || m.frequence_respiratoire < 8)}"><span>FR /min</span><b>${m.frequence_respiratoire}</b></div>
      <div class="${hors(m.acceleration_g >= 2.5)}"><span>Accél. g</span><b>${m.acceleration_g.toFixed(1)}</b></div>
    </div>
    <canvas class="sparkline" width="300" height="46"></canvas>
    <div class="muted" style="font-size:11px">${esc(m.capteur_id)} · ${heure(m.horodatage)}</div>` : '<p class="vide">En attente du capteur…</p>'}`;
  const c = el.querySelector('canvas');
  if (c) dessinerSparkline(c, t.historique, t.gravite);
}
function dessinerSparkline(canvas, valeurs, gravite) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width; const hgt = canvas.height;
  ctx.clearRect(0, 0, w, hgt);
  if (valeurs.length < 2) return;
  const min = Math.min(...valeurs, 50) - 5; const max = Math.max(...valeurs, 110) + 5;
  ctx.strokeStyle = gravite === 'CRITIQUE' ? '#c62828' : '#0f8a7e';
  ctx.lineWidth = 1.6; ctx.beginPath();
  valeurs.forEach((v, i) => {
    const x = (i / 89) * w; const y = hgt - ((v - min) / (max - min)) * hgt;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
}

// ---------- Tableau de bord médical (GraphQL) ----------
const REQ_PATIENTS = `query Patients($filtre: FiltrePatients) {
  patients(filtre: $filtre) {
    id nomComplet age service niveauRisque pathologies suiviADomicile
    derniereConstante { frequenceCardiaque spo2 }
  }
}`;
const REQ_DOSSIER = `query DossierConsolide($id: ID!, $par: Regroupement!) {
  patient(id: $id) {
    nomComplet age sexe service niveauRisque medecinReferent pathologies
    derniereConstante { horodatage frequenceCardiaque spo2 temperature tensionSystolique tensionDiastolique }
    alertes(limite: 5) { type gravite message horodatage }
    traitementEnCours { medicament dosage frequence }
    agregationSoins(par: $par) { cle nombre coutTotal }
    interventions { id statut creeLe }
  }
}`;
vues.dashboard = async () => {
  $('#contenu').innerHTML = `
    <div class="carte">
      <form class="ligne" id="form-filtre">
        <label>Recherche<input name="recherche" placeholder="nom, identifiant…"></label>
        <label>Service<select name="service"><option value="">Tous</option>${Object.keys(LIBELLES).filter((k) => k !== 'URGENCES').map((k) => `<option value="${k}">${LIBELLES[k]}</option>`).join('')}</select></label>
        <label>Pathologie<input name="pathologie" placeholder="ex. diabète"></label>
        <label>Niveau de risque<select name="niveauRisque"><option value="">Tous</option><option>CRITIQUE</option><option>ELEVE</option><option>MOYEN</option><option>FAIBLE</option></select></label>
        <button class="btn btn-primaire">Filtrer</button>
      </form>
    </div>
    <div class="grille g-detail">
      <div class="carte"><div class="carte-entete"><h2>Patients ${proto('GraphQL')}</h2><span class="muted" id="nb-patients"></span></div><div class="defilement" id="liste-patients"></div>
        <details><summary>Requête GraphQL envoyée</summary><pre class="code" id="req-liste"></pre></details></div>
      <div class="carte" id="detail-patient"><p class="vide">Sélectionnez un patient : profil, constantes, alertes, traitement et historique sont obtenus en <b>une seule requête</b>.</p></div>
    </div>`;
  const charger = async () => {
    const f = Object.fromEntries(new FormData($('#form-filtre')));
    const filtre = {};
    if (f.recherche) filtre.recherche = f.recherche;
    if (f.service) filtre.service = f.service;
    if (f.pathologie) filtre.pathologie = f.pathologie;
    if (f.niveauRisque) filtre.niveauRisque = [f.niveauRisque];
    $('#req-liste').textContent = `${REQ_PATIENTS}\n\n# variables\n${JSON.stringify({ filtre }, null, 2)}`;
    const { patients } = await gql(REQ_PATIENTS, { filtre });
    $('#nb-patients').textContent = `${patients.length} résultat(s)`;
    $('#liste-patients').innerHTML = patients.length ? `<table class="tableau"><thead><tr><th>Patient</th><th>Service</th><th>Risque</th><th>FC / SpO2</th></tr></thead><tbody>${patients.map((p) => `
      <tr class="cliquable" data-id="${p.id}"><td><b>${esc(p.nomComplet)}</b><br><span class="muted">${p.id} · ${p.age} ans · ${esc(p.pathologies.join(', '))}</span></td>
      <td>${esc(LIBELLES[p.service])}${p.suiviADomicile ? '<br><span class="muted">à domicile</span>' : ''}</td><td>${badge(p.niveauRisque)}</td>
      <td>${p.derniereConstante ? `${p.derniereConstante.frequenceCardiaque} / ${p.derniereConstante.spo2} %` : '<span class="muted">–</span>'}</td></tr>`).join('')}</tbody></table>`
      : '<p class="vide">Aucun patient ne correspond aux filtres.</p>';
    $$('#liste-patients tr.cliquable').forEach((tr) => tr.addEventListener('click', () => {
      $$('#liste-patients tr').forEach((x) => x.classList.remove('selection')); tr.classList.add('selection');
      chargerDossier(tr.dataset.id, 'TYPE');
    }));
  };
  $('#form-filtre').addEventListener('submit', (e) => { e.preventDefault(); charger().catch((err) => toast(esc(err.message), 'erreur')); });
  await charger();
};
async function chargerDossier(id, par) {
  const el = $('#detail-patient');
  const t0 = performance.now();
  const { patient: p } = await gql(REQ_DOSSIER, { id, par });
  const duree = Math.round(performance.now() - t0);
  const c = p.derniereConstante;
  const maxCout = Math.max(1, ...p.agregationSoins.map((a) => a.coutTotal));
  el.innerHTML = `
    <div class="carte-entete"><div><h2>${esc(p.nomComplet)}</h2><span class="muted">${p.age} ans · ${p.sexe} · ${esc(LIBELLES[p.service])} · ${esc(p.medecinReferent)}</span></div>${badge(p.niveauRisque)}</div>
    <div class="fiche"><dl>
      <dt>Pathologies</dt><dd>${esc(p.pathologies.join(', '))}</dd>
      <dt>Dernières constantes</dt><dd>${c ? `FC ${c.frequenceCardiaque} bpm · SpO2 ${c.spo2} % · ${c.temperature} °C · TA ${c.tensionSystolique}/${c.tensionDiastolique} <span class="muted">(${heure(c.horodatage)})</span>` : '<span class="muted">pas de télésurveillance</span>'}</dd>
      <dt>Traitement en cours</dt><dd>${p.traitementEnCours.map((t) => `${esc(t.medicament)} ${esc(t.dosage)} <span class="muted">(${esc(t.frequence)})</span>`).join('<br>')}</dd>
      <dt>Alertes récentes</dt><dd>${p.alertes.length ? p.alertes.map((a) => `${badge(a.gravite, a.type)} <span class="muted">${heure(a.horodatage)}</span>`).join(' ') : '<span class="muted">aucune</span>'}</dd>
      <dt>Interventions</dt><dd>${p.interventions.length ? p.interventions.map((i) => `<code>${esc(i.id)}</code> ${badge(i.statut)}`).join(' ') : '<span class="muted">aucune</span>'}</dd>
    </dl></div>
    <div class="carte-entete" style="margin-top:16px"><h2>Historique de soins agrégé</h2>
      <select id="regroupement">${['TYPE', 'MOIS', 'ANNEE'].map((r) => `<option ${r === par ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
    <div class="barres">${p.agregationSoins.slice(0, 12).map((a) => `<div class="barre"><span>${esc(a.cle)}</span><span class="piste"><i style="width:${(a.coutTotal / maxCout) * 100}%"></i></span><span class="muted">${a.nombre} · ${a.coutTotal} TND</span></div>`).join('')}</div>
    <p class="muted" style="font-size:12px">Agrégation calculée côté serveur : seul le résumé transite (${duree} ms, une requête).</p>
    <details><summary>Requête GraphQL envoyée</summary><pre class="code">${esc(REQ_DOSSIER)}\n\n# variables\n${esc(JSON.stringify({ id, par }))}</pre></details>`;
  $('#regroupement').addEventListener('change', (e) => chargerDossier(id, e.target.value));
}

// ---------- Orchestration ----------
vues.orchestration = async () => {
  $('#contenu').innerHTML = `
    <div class="carte">
      <div class="carte-entete"><h2>Processus métier : prise en charge automatisée d'une alerte à domicile</h2></div>
      <p class="muted" style="margin:0 0 12px">${proto('gRPC')} alerte critique → ${proto('SOAP')} dossier certifié + droits CNAM → ${proto('REST')} ambulance + consultation urgente → ${proto('SOAP')} feuille de soins → ${proto('GraphQL')} fiche d'intervention consolidée</p>
      <form class="ligne" id="form-declencher">
        <label>Patient<select name="patientId">${etat.patients.map((p) => `<option value="${p.id}">${p.id} — ${esc(p.prenom)} ${esc(p.nom)}</option>`).join('')}</select></label>
        <label>Type d'alerte<select name="type">${['ARRET_CARDIAQUE', 'CHUTE', 'DESATURATION', 'DETRESSE_RESPIRATOIRE', 'TACHYCARDIE', 'HYPERTHERMIE', 'HYPERTENSION'].map((t) => `<option>${t}</option>`).join('')}</select></label>
        <button class="btn btn-primaire">Déclencher le workflow</button>
      </form>
      <p class="muted" style="font-size:12px;margin:10px 0 0">Astuce : P006 a une vignette CNAM expirée (droits fermés), le workflow s'adapte.</p>
    </div>
    <div id="executions"></div>`;
  $('#form-declencher').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/orchestrateur/workflow/declencher', { methode: 'POST', corps: Object.fromEntries(new FormData(e.target)) }); } catch (err) { toast(esc(err.message), 'erreur'); }
  });
  majExecutions();
};
function majExecutions() {
  const el = $('#executions'); if (!el) return;
  const liste = [...etat.executions.values()].sort((a, b) => b.debut.localeCompare(a.debut)).slice(0, 15);
  el.innerHTML = liste.length ? liste.map((x) => `
    <div class="execution">
      <div class="carte-entete" style="margin:0"><div><b>${esc(x.id)}</b> — ${esc(nomPatient(x.patientId))} <span class="muted">${x.patientId}</span><br>
        <span class="muted">${heure(x.debut)} · ${badge('CRITIQUE', x.alerte.type)} ${esc(x.alerte.message)}</span></div>
        <div>${badge(x.statut)} ${x.dureeTotaleMs ? `<span class="muted">${x.dureeTotaleMs} ms</span>` : ''}</div></div>
      <ol class="etapes">${x.etapes.map((s) => `
        <li><span class="num ${s.statut}">${s.ordre}</span><span>${proto(s.protocole)}</span>
          <div><b>${esc(s.nom)}</b> ${s.statut !== 'OK' ? badge(s.statut) : ''}<div class="detail">${esc(s.detail)}</div></div>
          <span class="duree">${s.dureeMs} ms</span></li>`).join('')}</ol>
      ${x.erreur ? `<p class="erreur">${esc(x.erreur)}</p>` : ''}
    </div>`).join('') : '<div class="carte"><p class="vide">Aucune exécution. Injectez un incident (Télémétrie) ou déclenchez le workflow ci-dessus.</p></div>';
}

// ---------- Portail patient (REST) ----------
vues.portail = async () => {
  const estPatient = etat.utilisateur.role === 'PATIENT';
  const pid = estPatient ? etat.utilisateur.patientId : (vues.portail.pid || 'P001');
  $('#contenu').innerHTML = `
    ${estPatient ? '' : `<div class="carte"><form class="ligne"><label>Patient consulté<select id="choix-patient">${etat.patients.map((p) => `<option value="${p.id}" ${p.id === pid ? 'selected' : ''}>${p.id} — ${esc(p.prenom)} ${esc(p.nom)}</option>`).join('')}</select></label></form></div>`}
    <div class="carte">
      <div class="onglets" id="onglets-portail">
        <button data-o="rdv" class="actif">Rendez-vous</button><button data-o="ordonnances">Ordonnances</button><button data-o="profil">Profil</button>
      </div>
      <div id="panneau-portail"></div>
    </div>`;
  if (!estPatient) $('#choix-patient').addEventListener('change', (e) => { vues.portail.pid = e.target.value; vues.portail(); });
  const ouvrir = (o) => {
    $$('#onglets-portail button').forEach((b) => b.classList.toggle('actif', b.dataset.o === o));
    ({ rdv: panneauRdv, ordonnances: panneauOrdonnances, profil: panneauProfil })[o](pid).catch((e) => toast(esc(e.message), 'erreur'));
  };
  $$('#onglets-portail button').forEach((b) => b.addEventListener('click', () => ouvrir(b.dataset.o)));
  ouvrir('rdv');
};
async function panneauRdv(pid) {
  const el = $('#panneau-portail');
  el.innerHTML = `
    <div class="grille g2">
      <div>
        <h3>Prendre rendez-vous</h3>
        <form class="ligne" id="form-creneaux" style="margin:10px 0">
          <label>Spécialité<select name="specialite">${Object.keys(LIBELLES).filter((k) => k !== 'URGENCES').map((k) => `<option value="${k}">${LIBELLES[k]}</option>`).join('')}</select></label>
          <label>Date<input type="date" name="date"></label>
          <button class="btn">Rechercher</button>
        </form>
        <div id="creneaux"></div>
      </div>
      <div><h3>Mes rendez-vous</h3><div id="mes-rdv" style="margin-top:10px"></div></div>
    </div>`;
  const chercher = async () => {
    const f = Object.fromEntries(new FormData($('#form-creneaux')));
    const q = new URLSearchParams({ specialite: f.specialite, disponible: 'true', limite: '12' });
    if (f.date) q.set('date', f.date);
    const liste = await api(`/api/portail/creneaux?${q}`);
    $('#creneaux').innerHTML = liste.length ? `<table class="tableau"><tbody>${liste.map((c) => `<tr><td>${dateFr(c.date)} <b>${c.heure}</b></td><td>${esc(c.medecin)}</td><td><button class="btn btn-petit btn-primaire" data-c="${c.id}">Réserver</button></td></tr>`).join('')}</tbody></table>` : '<p class="vide">Aucun créneau disponible.</p>';
    $$('#creneaux button').forEach((b) => b.addEventListener('click', async () => {
      try { await api('/api/portail/rendez-vous', { methode: 'POST', corps: { patientId: pid, creneauId: b.dataset.c, motif: 'Consultation de suivi' } }); toast('Rendez-vous confirmé (201 Created)'); chercher(); listerRdv(); } catch (e) { toast(esc(e.message), 'erreur'); }
    }));
  };
  const listerRdv = async () => {
    const liste = await api(`/api/portail/rendez-vous?patientId=${pid}`);
    $('#mes-rdv').innerHTML = liste.length ? liste.sort((a, b) => `${a.date}${a.heure}`.localeCompare(`${b.date}${b.heure}`)).map((r) => `
      <div class="evt ${r.priorite === 'URGENTE' ? 'CRITIQUE' : ''}" style="margin-bottom:8px">
        <time>${dateFr(r.date)}<br><b>${r.heure}</b></time>
        <div><b>${esc(r.medecin)}</b> <span class="muted">${esc(LIBELLES[r.specialite])}</span><br><span class="muted">${esc(r.motif)}</span><br><code>${r.id}</code> ${r.priorite === 'URGENTE' ? badge('CRITIQUE', 'URGENTE') : ''}</div>
        <div>${badge(r.statut)}${r.statut === 'CONFIRME' ? `<br><button class="btn btn-petit" data-deplacer="${r.id}" data-spec="${r.specialite}" style="margin-top:6px">Déplacer</button><br><button class="btn btn-petit btn-discret" data-annuler="${r.id}">Annuler</button>` : ''}</div>
      </div>`).join('') : '<p class="vide">Aucun rendez-vous.</p>';
    $$('[data-annuler]').forEach((b) => b.addEventListener('click', async () => { await api(`/api/portail/rendez-vous/${b.dataset.annuler}`, { methode: 'DELETE' }); toast('Rendez-vous annulé (204 No Content)'); listerRdv(); chercher(); }));
    $$('[data-deplacer]').forEach((b) => b.addEventListener('click', async () => {
      const libres = await api(`/api/portail/creneaux?specialite=${b.dataset.spec}&disponible=true&limite=1`);
      if (!libres.length) return toast('Aucun autre créneau', 'erreur');
      try { await api(`/api/portail/rendez-vous/${b.dataset.deplacer}`, { methode: 'PUT', corps: { creneauId: libres[0].id } }); toast(`Déplacé au ${dateFr(libres[0].date)} ${libres[0].heure} (PUT)`); listerRdv(); chercher(); } catch (e) { toast(esc(e.message), 'erreur'); }
    }));
  };
  $('#form-creneaux').addEventListener('submit', (e) => { e.preventDefault(); chercher(); });
  await Promise.all([chercher(), listerRdv()]);
}
async function panneauOrdonnances(pid) {
  const liste = await api(`/api/portail/ordonnances?patientId=${pid}`);
  $('#panneau-portail').innerHTML = liste.length ? liste.map((o) => `
    <div class="execution"><div class="carte-entete" style="margin-bottom:6px"><div><b>${esc(o.id)}</b> — ${esc(o.medecin)} <span class="muted">${dateFr(o.date)}</span></div>${badge(o.statut === 'ACTIVE' ? 'OK' : 'IGNOREE', o.statut)}</div>
      <table class="tableau"><thead><tr><th>Médicament</th><th>Posologie</th><th>Durée</th></tr></thead><tbody>${o.lignes.map((l) => `<tr><td>${esc(l.medicament)}</td><td>${esc(l.posologie)}</td><td>${esc(l.duree)}</td></tr>`).join('')}</tbody></table></div>`).join('') : '<p class="vide">Aucune ordonnance.</p>';
}
async function panneauProfil(pid) {
  const p = await api(`/api/portail/patients/${pid}`);
  const cu = p.contactUrgence || {};
  $('#panneau-portail').innerHTML = `
    <form id="form-profil" class="grille g2" style="max-width:760px">
      <label>Nom<input value="${esc(p.prenom)} ${esc(p.nom)}" disabled></label>
      <label>Date de naissance<input value="${dateFr(p.dateNaissance)}" disabled></label>
      <label>Téléphone<input name="telephone" value="${esc(p.telephone)}"></label>
      <label>E-mail<input name="email" type="email" value="${esc(p.email)}"></label>
      <label style="grid-column:1/-1">Adresse<input name="adresse" value="${esc(p.adresse)}"></label>
      <label>Contact d'urgence<input name="cu_nom" value="${esc(cu.nom)}"></label>
      <label>Lien / téléphone<input name="cu_tel" value="${esc(cu.lien)} · ${esc(cu.telephone)}" disabled></label>
      <div><button class="btn btn-primaire">Enregistrer (PATCH)</button></div>
    </form>`;
  $('#form-profil').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      await api(`/api/portail/patients/${pid}`, { methode: 'PATCH', corps: { telephone: f.telephone, email: f.email, adresse: f.adresse, contactUrgence: { ...cu, nom: f.cu_nom } } });
      toast('Profil mis à jour');
    } catch (err) { toast(esc(err.message), 'erreur'); }
  });
}

// ---------- Dossier & assurance (SOAP) ----------
const OPERATIONS_SOAP = {
  verifierDroitsCNAM: { titre: 'Vérifier les droits CNAM', champs: [['identifiantPatient', 'patient'], ['codeActe', 'acte']] },
  consulterDossierPatient: { titre: 'Consulter le dossier certifié', champs: [['identifiantPatient', 'patient']] },
  emettreFeuilleDeSoins: { titre: 'Émettre une feuille de soins', champs: [['identifiantPatient', 'patient'], ['medecin', 'texte', 'Dr. Sami Ben Ali'], ['etablissement', 'texte', 'Hôpital Charles Nicolle'], ['actes', 'actes']] },
  consulterHistorique: { titre: 'Historique certifié', champs: [['identifiantPatient', 'patient']] },
  comparerGaranties: { titre: 'Comparer deux prises en charge', champs: [['numeroFeuilleA', 'texte', 'FS-2026-001001'], ['numeroFeuilleB', 'texte', 'FS-2026-001002']] },
  verifierSignature: { titre: 'Vérifier une signature', champs: [['numeroFeuille', 'texte', 'FS-2026-001001'], ['signatureNumerique', 'texte', '']] },
};
const ACTES = ['C', 'CS', 'V', 'K', 'Z', 'B', 'AMI', 'URG'];
vues.assurance = async () => {
  $('#contenu').innerHTML = `
    <div class="grille g-detail">
      <div class="carte">
        <div class="carte-entete"><h2>Opération SOAP ${proto('SOAP')}</h2><a class="muted" href="${GW}/soap/dossier?wsdl" target="_blank" rel="noopener">WSDL ↗</a></div>
        <div class="onglets" id="ops">${Object.entries(OPERATIONS_SOAP).map(([k, o], i) => `<button data-op="${k}" class="${i ? '' : 'actif'}">${esc(o.titre)}</button>`).join('')}</div>
        <form id="form-soap" class="grille" style="gap:12px"></form>
      </div>
      <div class="carte" id="resultat-soap"><p class="vide">Le résultat (et les enveloppes XML échangées) s'affiche ici.</p></div>
    </div>`;
  const formulaire = (op) => {
    $$('#ops button').forEach((b) => b.classList.toggle('actif', b.dataset.op === op));
    const champ = ([nom, type, defaut]) => {
      if (type === 'patient') return `<label>${nom}<select name="${nom}">${etat.patients.map((p) => `<option value="${p.id}">${p.id} — ${esc(p.prenom)} ${esc(p.nom)}</option>`).join('')}</select></label>`;
      if (type === 'acte') return `<label>${nom} (lettre-clé)<select name="${nom}">${ACTES.map((a) => `<option ${a === 'CS' ? 'selected' : ''}>${a}</option>`).join('')}</select></label>`;
      if (type === 'actes') return `<fieldset style="border:1px solid var(--bord);border-radius:8px;display:grid;gap:8px"><legend class="muted">actes cotés</legend>
        ${[['CS', 1], ['K', 15], ['B', 0]].map(([a, c], i) => `<div class="ligne"><label>Lettre-clé<select name="acte${i}">${ACTES.map((x) => `<option ${x === a ? 'selected' : ''}>${x}</option>`).join('')}</select></label><label>Coefficient<input name="coef${i}" type="number" min="0" step="1" value="${c}"></label></div>`).join('')}
        <span class="muted" style="font-size:12px">Coefficient 0 = ligne ignorée</span></fieldset>`;
      return `<label>${nom}<input name="${nom}" value="${esc(defaut || '')}"></label>`;
    };
    $('#form-soap').innerHTML = OPERATIONS_SOAP[op].champs.map(champ).join('') + '<div><button class="btn btn-primaire">Envoyer la requête SOAP</button></div>';
    $('#form-soap').dataset.op = op;
  };
  $$('#ops button').forEach((b) => b.addEventListener('click', () => formulaire(b.dataset.op)));
  formulaire('verifierDroitsCNAM');
  $('#form-soap').addEventListener('submit', async (e) => {
    e.preventDefault();
    const op = e.target.dataset.op;
    const f = Object.fromEntries(new FormData(e.target));
    let corps = '';
    for (const [nom, type] of OPERATIONS_SOAP[op].champs) {
      if (type === 'actes') {
        const actes = [0, 1, 2].filter((i) => Number(f[`coef${i}`]) > 0).map((i) => `<d:acte><d:lettreCle>${f[`acte${i}`]}</d:lettreCle><d:coefficient>${Number(f[`coef${i}`])}</d:coefficient></d:acte>`).join('');
        corps += `<d:actes>${actes}</d:actes>`;
      } else corps += `<d:${nom}>${esc(f[nom])}</d:${nom}>`;
    }
    try { afficherResultatSoap(op, await soap(op, corps)); } catch (err) { toast(esc(err.message), 'erreur'); }
  });
};
function resumeFeuille(f) {
  return `<div class="execution"><div class="carte-entete" style="margin-bottom:6px"><b>${esc(xv(f, 'numeroFeuille'))}</b>${badge('OK', xv(f, 'statut'))}</div>
    <span class="muted">${dateFr(xv(f, 'dateEmission'))} · ${esc(xv(f, 'medecin'))} · ${esc(xv(f, 'etablissement'))}</span>
    <table class="tableau" style="margin-top:6px"><tbody>${xall(f, 'ligne').map((l) => `<tr><td><b>${esc(xv(l, 'lettreCle'))}</b> × ${esc(xv(l, 'coefficient'))}</td><td>${esc(xv(l, 'libelle'))}</td><td style="text-align:right">${tnd(xv(l, 'montant'))}</td></tr>`).join('')}
    <tr><td colspan="2"><b>Total</b> — taux ${esc(xv(f, 'tauxApplique'))} %</td><td style="text-align:right"><b>${tnd(xv(f, 'montantTotal'))}</b></td></tr>
    <tr><td colspan="2">Part CNAM / ticket modérateur</td><td style="text-align:right">${tnd(xv(f, 'partCNAM'))} / ${tnd(xv(f, 'ticketModerateur'))}</td></tr></tbody></table>
    <div class="muted" style="font-size:11px;word-break:break-all">Signature HMAC-SHA256 : ${esc(xv(f, 'signatureNumerique'))}</div></div>`;
}
function afficherResultatSoap(op, r) {
  const d = r.doc;
  let resume;
  if (r.faute) resume = `<p class="erreur"><b>SOAP Fault</b> (HTTP ${r.status}) : ${esc(r.faute)}</p>`;
  else if (op === 'verifierDroitsCNAM') {
    resume = `<div class="fiche"><dl>
      <dt>Assuré</dt><dd><b>${esc(xv(d, 'nomComplet'))}</b> — matricule ${esc(xv(d, 'matriculeCNAM'))}</dd>
      <dt>Droits</dt><dd>${xv(d, 'droitsOuverts') === 'true' ? badge('OK', 'OUVERTS') : badge('CRITIQUE', 'FERMÉS')} ${esc(xv(d, 'statutAffiliation'))}</dd>
      <dt>Vignette</dt><dd>${esc(xv(d, 'codeVignette'))} — validité ${dateFr(xv(d, 'dateValiditeVignette'))}</dd>
      <dt>Filière</dt><dd>${esc(xv(d, 'filiere'))} ${xv(d, 'apci') === 'true' ? badge('MOYEN', 'APCI') : ''}</dd>
      <dt>Taux acte ${esc(xv(d, 'codeActe'))}</dt><dd><b>${esc(xv(d, 'tauxRemboursement'))} %</b></dd>
      <dt>Plafond annuel</dt><dd>${xv(d, 'apci') === 'true' ? 'sans plafond' : `${tnd(xv(d, 'consommeAnnuel'))} consommés sur ${tnd(xv(d, 'plafondAnnuel'))}`}</dd>
      <dt>Motif</dt><dd>${esc(xv(d, 'motif'))}</dd></dl></div>`;
  } else if (op === 'consulterDossierPatient') {
    resume = `<div class="fiche"><dl>
      <dt>Patient</dt><dd><b>${esc(xv(d, 'prenom'))} ${esc(xv(d, 'nom'))}</b> (${esc(xv(d, 'sexe'))}, né(e) le ${dateFr(xv(d, 'dateNaissance'))})</dd>
      <dt>CIN</dt><dd>${esc(xv(d, 'cin'))}</dd><dt>Groupe sanguin</dt><dd><b>${esc(xv(d, 'groupeSanguin'))}</b></dd>
      <dt>Allergies</dt><dd>${xall(d, 'allergie').map((a) => badge('CRITIQUE', a.textContent)).join(' ') || 'aucune'}</dd>
      <dt>Antécédents</dt><dd>${xall(d, 'antecedent').map((a) => `${dateFr(xv(a, 'date'))} — ${esc(xv(a, 'libelle'))}`).join('<br>')}</dd>
      <dt>Médecin traitant</dt><dd>${esc(xv(d, 'medecinTraitant'))}</dd><dt>Adresse</dt><dd>${esc(xv(d, 'adresse'))}</dd></dl></div>`;
  } else if (op === 'emettreFeuilleDeSoins') resume = resumeFeuille(xall(d, 'feuille')[0]);
  else if (op === 'consulterHistorique') {
    resume = `<p><b>${esc(xv(d, 'nombreFeuilles'))}</b> feuille(s) — facturé ${tnd(xv(d, 'totalFacture'))}, remboursé ${tnd(xv(d, 'totalRembourse'))}</p>${xall(d, 'feuille').map(resumeFeuille).join('')}`;
  } else if (op === 'comparerGaranties') {
    resume = `<p><b>${esc(xv(d, 'conclusion'))}</b><br>Plus favorable : ${esc(xv(d, 'priseEnChargeLaPlusFavorable'))}<br>Écart part CNAM (B − A) : ${tnd(xv(d, 'ecartPartCNAM'))}</p>${resumeFeuille(xall(d, 'feuilleA')[0])}${resumeFeuille(xall(d, 'feuilleB')[0])}`;
  } else resume = `<p>${xv(d, 'valide') === 'true' ? badge('OK', 'VALIDE') : badge('CRITIQUE', 'INVALIDE')} ${esc(xv(d, 'message'))}</p>`;
  $('#resultat-soap').innerHTML = `<div class="carte-entete"><h2>${esc(OPERATIONS_SOAP[op].titre)}</h2>${badge(r.faute ? 'ECHEC' : 'OK', `HTTP ${r.status}`)}</div>${resume}
    <details><summary>Requête SOAP envoyée</summary><pre class="code">${xmlColore(r.requete)}</pre></details>
    <details><summary>Réponse SOAP reçue</summary><pre class="code">${xmlColore(r.reponse)}</pre></details>`;
}

// ---------- Architecture & API ----------
vues.architecture = async () => {
  const sante = await fetch(`${GW}/health`).then((r) => r.json()).catch(() => ({ services: [] }));
  const cases = [
    { x: 30, y: 300, l: 'Service SOAP', s: 'Dossier patient & CNAM', p: 'SOAP', port: ':8001' },
    { x: 250, y: 300, l: 'Service REST', s: 'Portail & rendez-vous', p: 'REST', port: ':8002' },
    { x: 470, y: 300, l: 'Service GraphQL', s: 'Tableau de bord médical', p: 'GraphQL', port: ':8003' },
    { x: 690, y: 300, l: 'Service gRPC', s: 'Télémétrie & alertes', p: 'gRPC', port: ':50051' },
  ];
  const couleur = { SOAP: '#7b4fb8', REST: '#1f6fd1', GraphQL: '#d6338a', gRPC: '#0f8a7e' };
  $('#contenu').innerHTML = `
    <div class="carte schema"><div class="carte-entete"><h2>Architecture microservices</h2><span class="muted">chaque service dans son conteneur Docker</span></div>
    <svg viewBox="0 0 900 470" role="img" aria-label="Architecture de la plateforme">
      <defs><marker id="fl" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" fill="#8a9aa5"/></marker></defs>
      <g font-family="Segoe UI, sans-serif" font-size="13">
        <rect x="330" y="10" width="240" height="54" rx="10" fill="#fff" stroke="#c9d4db"/><text x="450" y="34" text-anchor="middle" font-weight="600">Client web</text><text x="450" y="52" text-anchor="middle" fill="#5b6b77" font-size="11">navigateur · :3000</text>
        <line x1="450" y1="64" x2="450" y2="104" stroke="#8a9aa5" marker-end="url(#fl)"/>
        <text x="460" y="88" fill="#5b6b77" font-size="11">HTTP · JWT · SSE</text>
        <rect x="250" y="106" width="400" height="62" rx="10" fill="#e6f4f2" stroke="#0f766e"/><text x="450" y="131" text-anchor="middle" font-weight="600" fill="#0f766e">API Gateway :8080</text><text x="450" y="151" text-anchor="middle" fill="#41605c" font-size="11">auth JWT · rôles · routage · passerelle gRPC→SSE · /health</text>
        <rect x="365" y="196" width="170" height="56" rx="10" fill="#fff4e0" stroke="#b26a00"/><text x="450" y="220" text-anchor="middle" font-weight="600" fill="#7a4a00">Orchestrateur :8004</text><text x="450" y="238" text-anchor="middle" fill="#7a4a00" font-size="11">workflow d'urgence</text>
        <line x1="450" y1="168" x2="450" y2="194" stroke="#8a9aa5" marker-end="url(#fl)"/>
        ${cases.map((c) => `<line x1="${c.x + 95}" y1="168" x2="${c.x + 95}" y2="298" stroke="#c9d4db" marker-end="url(#fl)"/>`).join('')}
        ${cases.map((c) => `<path d="M450 252 C 450 280, ${c.x + 60} 270, ${c.x + 60} 298" fill="none" stroke="#e0b25e" stroke-dasharray="4 3" marker-end="url(#fl)"/>`).join('')}
        ${cases.map((c) => `<g><rect x="${c.x}" y="300" width="190" height="74" rx="10" fill="#fff" stroke="${couleur[c.p]}" stroke-width="1.5"/>
          <rect x="${c.x}" y="300" width="190" height="6" rx="3" fill="${couleur[c.p]}"/>
          <text x="${c.x + 95}" y="328" text-anchor="middle" font-weight="600">${c.l}</text><text x="${c.x + 95}" y="346" text-anchor="middle" fill="#5b6b77" font-size="11">${c.s}</text>
          <text x="${c.x + 95}" y="363" text-anchor="middle" fill="${couleur[c.p]}" font-size="11" font-weight="600">${c.p} ${c.port}</text></g>`).join('')}
        <rect x="690" y="410" width="190" height="46" rx="10" fill="#fff" stroke="#c9d4db" stroke-dasharray="4 3"/><text x="785" y="430" text-anchor="middle" font-weight="600">Capteurs IoT simulés</text><text x="785" y="446" text-anchor="middle" fill="#5b6b77" font-size="11">client streaming gRPC</text>
        <line x1="785" y1="410" x2="785" y2="376" stroke="#0f8a7e" marker-end="url(#fl)"/>
        <text x="30" y="120" fill="#b26a00" font-size="11">- - - appels orchestrés</text><text x="30" y="138" fill="#8a9aa5" font-size="11">—— routage Gateway</text>
      </g>
    </svg></div>
    <div class="grille g2">
      <div class="carte"><h2>État des services</h2><table class="tableau" style="margin-top:10px"><thead><tr><th>Service</th><th>Statut</th><th>Latence</th></tr></thead><tbody>
        ${(sante.services || []).map((s) => `<tr><td>${esc(s.nom)}</td><td>${badge(s.statut)}</td><td>${s.latenceMs} ms</td></tr>`).join('')}</tbody></table></div>
      <div class="carte"><h2>Documentation technique (contrats)</h2><table class="tableau" style="margin-top:10px"><tbody>
        <tr><td>${proto('REST')}</td><td>OpenAPI 3</td><td><a href="${GW}/api/portail/docs/" target="_blank" rel="noopener">Swagger UI</a> · <a href="${GW}/docs/openapi.yaml" target="_blank" rel="noopener">openapi.yaml</a></td></tr>
        <tr><td>${proto('SOAP')}</td><td>WSDL 1.1</td><td><a href="${GW}/soap/dossier?wsdl" target="_blank" rel="noopener">dossier-patient.wsdl</a></td></tr>
        <tr><td>${proto('GraphQL')}</td><td>SDL</td><td><a href="${GW}/docs/schema.graphql" target="_blank" rel="noopener">schema.graphql</a></td></tr>
        <tr><td>${proto('gRPC')}</td><td>Protocol Buffers</td><td><a href="${GW}/docs/telemetrie.proto" target="_blank" rel="noopener">telemetrie.proto</a></td></tr>
      </tbody></table></div>
    </div>`;
};

// ---------- Démarrage ----------
$('#form-connexion').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  try { $('#erreur-connexion').hidden = true; await connexion(f.identifiant, f.motDePasse); await demarrerApplication(); }
  catch (err) { $('#erreur-connexion').textContent = err.message === 'Failed to fetch' ? `API Gateway injoignable (${GW})` : err.message; $('#erreur-connexion').hidden = false; }
});
$$('.comptes-demo button').forEach((b) => b.addEventListener('click', () => {
  $('#form-connexion [name=identifiant]').value = b.dataset.id;
  $('#form-connexion [name=motDePasse]').value = b.dataset.mdp;
  $('#form-connexion').requestSubmit();
}));
$('#btn-deconnexion').addEventListener('click', deconnexion);
if (etat.token && etat.utilisateur) demarrerApplication().catch(deconnexion);
