// =====================================================================
//  Tests de bout en bout via l'API Gateway (Node >= 18, aucune dépendance)
//  Usage : node tests/e2e.mjs [http://localhost:8080]
// =====================================================================
const GW = process.argv[2] || process.env.GATEWAY_URL || 'http://localhost:8080';
let reussis = 0; let echoues = 0;

function verifier(nom, condition, info = '') {
  if (condition) { reussis++; console.log(`  \x1b[32m✔\x1b[0m ${nom}`); }
  else { echoues++; console.log(`  \x1b[31m✘ ${nom}\x1b[0m ${info}`); }
}
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(methode, chemin, { token, json, corps, entetes = {} } = {}) {
  const h = { ...entetes };
  if (token) h.Authorization = `Bearer ${token}`;
  if (json !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(GW + chemin, { method: methode, headers: h, body: json !== undefined ? JSON.stringify(json) : corps });
  const texte = await res.text();
  let data; try { data = JSON.parse(texte); } catch { data = texte; }
  return { status: res.status, data, headers: res.headers };
}
const login = async (identifiant, motDePasse) => (await http('POST', '/auth/login', { json: { identifiant, motDePasse } })).data.token;
const gql = async (token, query, variables) => (await http('POST', '/graphql', { token, json: { query, variables } })).data;
const enveloppe = (op, corps) => `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:d="http://smarthealth.tn/dossier">
  <soapenv:Body><d:${op}Request>${corps}</d:${op}Request></soapenv:Body>
</soapenv:Envelope>`;
const soap = (token, op, corps) => http('POST', '/soap/dossier', {
  token, corps: enveloppe(op, corps), entetes: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"http://smarthealth.tn/dossier/${op}"` },
});

console.log(`\nTests de bout en bout — Gateway ${GW}\n`);

console.log('1. API Gateway & sécurité');
const sante = await http('GET', '/health');
verifier('les 5 services sont UP', sante.status === 200 && sante.data.global === 'UP', JSON.stringify(sante.data));
verifier('accès refusé sans jeton (401)', (await http('GET', '/api/portail/patients')).status === 401);
verifier('identifiants invalides refusés (401)', (await http('POST', '/auth/login', { json: { identifiant: 'admin', motDePasse: 'x' } })).status === 401);
const medecin = await login('dr.benali', 'medecin123');
const patient = await login('P001', 'patient123');
verifier('connexion médecin et patient (JWT)', !!medecin && !!patient);
verifier('un patient ne peut pas interroger GraphQL (403)', (await http('POST', '/graphql', { token: patient, json: { query: '{ statistiques { totalPatients } }' } })).status === 403);
verifier("un patient ne voit pas le profil d'un autre (403)", (await http('GET', '/api/portail/patients/P002', { token: patient })).status === 403);
verifier('en-tête X-Request-Id ajouté par la Gateway', !!sante.headers.get('x-request-id'));

console.log('\n2. Service REST — portail patient & rendez-vous');
const creneaux = (await http('GET', '/api/portail/creneaux?specialite=CARDIOLOGIE&disponible=true&limite=5', { token: patient })).data;
verifier('GET /creneaux filtrés', Array.isArray(creneaux) && creneaux.length > 0 && creneaux.every((c) => c.specialite === 'CARDIOLOGIE'));
const cree = await http('POST', '/api/portail/rendez-vous', { token: patient, json: { patientId: 'P001', creneauId: creneaux[0].id, motif: 'Contrôle' } });
verifier('POST /rendez-vous → 201 + Location', cree.status === 201 && !!cree.headers.get('location'), JSON.stringify(cree.data));
verifier('POST sur un créneau déjà pris → 409', (await http('POST', '/api/portail/rendez-vous', { token: patient, json: { patientId: 'P001', creneauId: creneaux[0].id } })).status === 409);
const modif = await http('PUT', `/api/portail/rendez-vous/${cree.data.id}`, { token: patient, json: { creneauId: creneaux[1].id, motif: 'Contrôle tensionnel' } });
verifier('PUT /rendez-vous/{id} (changement de créneau)', modif.status === 200 && modif.data.creneauId === creneaux[1].id);
const mesRdv = (await http('GET', '/api/portail/rendez-vous', { token: patient })).data;
verifier('GET /rendez-vous filtré sur le patient connecté', mesRdv.length > 0 && mesRdv.every((r) => r.patientId === 'P001'));
verifier('DELETE /rendez-vous/{id} → 204', (await http('DELETE', `/api/portail/rendez-vous/${cree.data.id}`, { token: patient })).status === 204);
const ords = (await http('GET', '/api/portail/ordonnances', { token: patient })).data;
verifier('GET /ordonnances (historique des prescriptions)', ords.length >= 1 && ords[0].lignes.length > 0);
const profil = await http('PATCH', '/api/portail/patients/P001', { token: patient, json: { telephone: '+216 22 000 111' } });
verifier('PATCH /patients/{id} (mise à jour du profil)', profil.status === 200 && profil.data.telephone === '+216 22 000 111');
verifier('validation : champ non modifiable → 400', (await http('PATCH', '/api/portail/patients/P001', { token: patient, json: { nom: 'X' } })).status === 400);

// Contrôle de propriété : P001 ne touche pas aux ressources de P002
const libre = (await http('GET', '/api/portail/creneaux?disponible=true&limite=2', { token: medecin })).data;
const autre = (await http('POST', '/api/portail/rendez-vous', { token: medecin, json: { patientId: 'P002', creneauId: libre[0].id } })).data;
const chemin = `/api/portail/rendez-vous/${autre.id}`;
verifier("lire le rendez-vous d'un autre patient → 403", (await http('GET', chemin, { token: patient })).status === 403);
verifier("modifier ou annuler celui d'un autre → 403", (await http('PUT', chemin, { token: patient, json: { motif: 'x' } })).status === 403 && (await http('DELETE', chemin, { token: patient })).status === 403);
verifier("le rendez-vous de l'autre patient est intact", (await http('GET', chemin, { token: medecin })).data.statut === 'CONFIRME');
verifier("réserver au nom d'un autre patient → 403", (await http('POST', '/api/portail/rendez-vous', { token: patient, json: { patientId: 'P002', creneauId: libre[1].id } })).status === 403);
verifier("lire l'ordonnance d'un autre → 403, la sienne → 200", (await http('GET', '/api/portail/ordonnances/ORD-0003', { token: patient })).status === 403 && (await http('GET', '/api/portail/ordonnances/ORD-0001', { token: patient })).status === 200);
verifier("réservation d'urgence interdite à un patient → 403", (await http('POST', '/api/portail/rendez-vous/urgence', { token: patient, json: { patientId: 'P001' } })).status === 403);
await http('DELETE', chemin, { token: medecin });

console.log('\n3. Service SOAP — dossier patient & CNAM');
const wsdl = await http('GET', '/soap/dossier?wsdl');
verifier('WSDL publié par la Gateway', wsdl.status === 200 && String(wsdl.data).includes('DossierPatientService'));
const droits = await soap(medecin, 'verifierDroitsCNAM', '<d:identifiantPatient>P004</d:identifiantPatient><d:codeActe>CS</d:codeActe>');
verifier('verifierDroitsCNAM : filière REMBOURSEMENT à 50 %', droits.status === 200 && /<tauxRemboursement>50</.test(droits.data));
const ferme = await soap(medecin, 'verifierDroitsCNAM', '<d:identifiantPatient>P006</d:identifiantPatient><d:codeActe>C</d:codeActe>');
verifier('verifierDroitsCNAM : vignette expirée → droits fermés', /<droitsOuverts>false</.test(ferme.data));
const feuille = await soap(medecin, 'emettreFeuilleDeSoins', '<d:identifiantPatient>P001</d:identifiantPatient><d:medecin>Dr. Sami Ben Ali</d:medecin><d:etablissement>Hôpital Charles Nicolle</d:etablissement><d:actes><d:acte><d:lettreCle>CS</d:lettreCle><d:coefficient>1</d:coefficient></d:acte><d:acte><d:lettreCle>K</d:lettreCle><d:coefficient>15</d:coefficient></d:acte></d:actes>');
const numero = (String(feuille.data).match(/<numeroFeuille>([^<]+)</) || [])[1];
verifier('emettreFeuilleDeSoins : APCI → 100 %, signature HMAC', !!numero && /<tauxApplique>100</.test(feuille.data) && /<signatureNumerique>[0-9a-f]{64}</.test(feuille.data));
const histo = await soap(medecin, 'consulterHistorique', '<d:identifiantPatient>P001</d:identifiantPatient>');
verifier('consulterHistorique contient la nouvelle feuille', String(histo.data).includes(numero));
const premier = [...String(histo.data).matchAll(/<numeroFeuille>([^<]+)</g)].map((m) => m[1]);
const comp = await soap(medecin, 'comparerGaranties', `<d:numeroFeuilleA>${premier[0]}</d:numeroFeuilleA><d:numeroFeuilleB>${premier[1]}</d:numeroFeuilleB>`);
verifier('comparerGaranties entre deux prises en charge', /<conclusion>/.test(comp.data));
const faute = await soap(medecin, 'consulterDossierPatient', '<d:identifiantPatient>P999</d:identifiantPatient>');
verifier('patient inconnu → SOAP Fault (HTTP 500)', faute.status === 500 && /<faultstring>Patient inconnu/.test(faute.data));

console.log('\n4. Service GraphQL — tableau de bord médical');
const r1 = await gql(medecin, `{ patients(filtre: { service: CARDIOLOGIE }) { id nomComplet niveauRisque } }`);
verifier('filtrage par service hospitalier', r1.data.patients.length === 2 && r1.data.patients.every((p) => ['P001', 'P005'].includes(p.id)));
const r2 = await gql(medecin, `{ patients(filtre: { pathologie: "asthme" }) { id } }`);
verifier('filtrage par pathologie (insensible aux accents/casse)', r2.data.patients.map((p) => p.id).sort().join() === 'P004,P008');
const r3 = await gql(medecin, `query($id: ID!) { patient(id: $id) { nomComplet age derniereConstante { frequenceCardiaque spo2 } alertes(limite: 3) { type } traitementEnCours { medicament dosage } agregationSoins(par: TYPE) { cle nombre coutTotal } } }`, { id: 'P001' });
verifier('dossier consolidé en une seule requête', !!r3.data.patient && r3.data.patient.traitementEnCours.length === 3 && r3.data.patient.agregationSoins.length > 0, JSON.stringify(r3.errors));
verifier('constantes vitales synchronisées depuis gRPC', !!r3.data.patient.derniereConstante, '(capteurs IoT démarrés ?)');
const r4 = await gql(medecin, `{ patient(id: "P999") { id } }`);
verifier('patient inexistant → null', r4.data.patient === null);

console.log('\n5. Service gRPC (via passerelle HTTP) + 6. Orchestration du workflow');
const derniere = await http('GET', '/api/telemetrie/patients/P002/derniere', { token: medecin });
verifier('DerniereMesure (unaire gRPC)', derniere.status === 200 && derniere.data.patient_id === 'P002', '(capteurs IoT démarrés ?)');
const inj = await http('POST', '/api/telemetrie/injecter', { token: medecin, json: { patientId: 'P003', incident: 'CHUTE' } });
verifier('InjecterMesure : chute détectée (CRITIQUE)', inj.status === 201 && inj.data.alertes.some((a) => a.type === 'CHUTE' && a.gravite === 'CRITIQUE'), JSON.stringify(inj.data));
const idAlerte = inj.data.alertes && inj.data.alertes[0] && inj.data.alertes[0].id;
let exec = null;
for (let i = 0; i < 20 && !(exec && exec.fin); i++) {
  await attendre(500);
  const liste = (await http('GET', '/api/orchestrateur/executions?patientId=P003&limite=10', { token: medecin })).data;
  exec = liste.find((e) => e.alerte.id === idAlerte) || null;
}
if (!exec) console.log("     (si l'alerte a été regroupée avec une intervention de moins de 2 min, relancer les tests plus tard)");
verifier('workflow déclenché automatiquement et terminé', !!exec && exec.statut === 'TERMINE', JSON.stringify(exec && exec.etapes.map((e) => `${e.nom}:${e.statut}:${e.detail}`)));
if (exec) {
  const protos = exec.etapes.map((e) => e.protocole);
  verifier('le workflow traverse gRPC → SOAP → REST → GraphQL', ['gRPC', 'SOAP', 'REST', 'GraphQL'].every((p) => protos.includes(p)));
  console.log(`     ${exec.id} : ${exec.etapes.length} étapes en ${exec.dureeTotaleMs} ms`);
  const fiche = await gql(medecin, `query($id: ID!) { ficheIntervention(id: $id) { statut patient { niveauRisque } ambulance { ambulanceId } rendezVous { specialite } couverture { droitsOuverts } numeroFeuilleDeSoins } }`, { id: exec.id });
  const f = fiche.data.ficheIntervention;
  verifier('fiche d\'intervention consolidée visible dans GraphQL', !!f && f.patient.niveauRisque === 'CRITIQUE' && !!f.ambulance && f.rendezVous.specialite === 'GERIATRIE' && !!f.numeroFeuilleDeSoins, JSON.stringify(fiche));
}
// Carte temps réel : le véhicule engagé avance et l'itinéraire est disponible
const positions = async () => (await http('GET', '/api/portail/ambulances/positions', { token: medecin })).data;
const p1 = await positions();
const engagee = p1.find((a) => a.patientId === 'P003');
verifier('carte : 4 ambulances géolocalisées, une engagée pour P003', p1.length === 4 && p1.every((a) => a.position.length === 2) && !!engagee, JSON.stringify(p1));
if (engagee) {
  await attendre(2500);
  const p2 = (await positions()).find((a) => a.ambulanceId === engagee.ambulanceId);
  verifier('carte : le véhicule se déplace en temps réel', engagee.phase === 'SUR_PLACE' || String(p2.position) !== String(engagee.position), JSON.stringify([engagee, p2]));
  const iti = (await http('GET', `/api/portail/interventions-ambulance/${engagee.interventionId}/itineraire`, { token: medecin })).data;
  verifier('carte : itinéraire routier (domicile puis hôpital)', iti.versPatient.points.length > 1 && iti.versHopital.points.length > 1);
}
const flux = await fetch(`${GW}/api/portail/ambulances/flux?token=${medecin}`);
const lecteur = flux.body.getReader();
const bloc = new TextDecoder().decode((await lecteur.read()).value);
await lecteur.cancel();
verifier('carte : flux SSE des positions via la Gateway', bloc.includes('event: positions'));
verifier('carte : interdite à un patient (403)', (await http('GET', '/api/portail/ambulances/positions', { token: patient })).status === 403);
// Cas des droits fermés : P006 (vignette expirée) → feuille de soins non émise, workflow malgré tout complet
const man = await http('POST', '/api/orchestrateur/workflow/declencher', { token: medecin, json: { patientId: 'P006', type: 'HYPERTHERMIE' } });
const etapeFeuille = man.data && man.data.etapes && man.data.etapes.find((e) => e.nom.startsWith('Émission'));
verifier('droits CNAM fermés : feuille ignorée, prise en charge maintenue', man.status === 201 && man.data.statut === 'TERMINE' && etapeFeuille.statut === 'IGNOREE');

console.log(`\nRésultat : ${reussis} réussis, ${echoues} échoués\n`);
process.exit(echoues ? 1 : 0);
