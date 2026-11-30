// =====================================================================
//  Processus métier : prise en charge automatisée d'une alerte médicale
//  à domicile.
//   1. gRPC    : réception de l'alerte critique (flux temps réel)
//   2. SOAP    : consultation du dossier patient certifié
//   3. SOAP    : vérification des droits CNAM (acte URG)
//   4. REST    : envoi d'une ambulance (si urgence vitale)
//   5. REST    : réservation d'un créneau de consultation urgente
//   6. SOAP    : émission de la feuille de soins certifiée (si droits ouverts)
//   7. GraphQL : passage du patient en risque CRITIQUE
//   8. GraphQL : création de la fiche d'intervention consolidée
// =====================================================================
const crypto = require('crypto');
const { appelSoap, appelRest, appelGraphQL, enTableau } = require('./clients');

const SPECIALITE_PAR_ALERTE = {
  TACHYCARDIE: 'CARDIOLOGIE', BRADYCARDIE: 'CARDIOLOGIE', ARRET_CARDIAQUE: 'CARDIOLOGIE', HYPERTENSION: 'CARDIOLOGIE',
  DESATURATION: 'PNEUMOLOGIE', DETRESSE_RESPIRATOIRE: 'PNEUMOLOGIE', CHUTE: 'GERIATRIE', HYPERTHERMIE: 'MEDECINE_INTERNE',
};
const URGENCES_VITALES = new Set(['ARRET_CARDIAQUE', 'CHUTE', 'DETRESSE_RESPIRATOIRE', 'DESATURATION', 'TACHYCARDIE', 'BRADYCARDIE']);
const TENTATIVES = Number(process.env.TENTATIVES || 2);

const MUTATION_RISQUE = `mutation($patientId: ID!, $niveau: NiveauRisque!) {
  ajusterNiveauRisque(patientId: $patientId, niveau: $niveau) { id niveauRisque } }`;
const MUTATION_FICHE = `mutation($input: FicheInterventionInput!) {
  creerFicheIntervention(input: $input) { id statut creeLe } }`;

async function avecReessai(fn) {
  let derniere;
  for (let i = 1; i <= TENTATIVES; i++) {
    try { return await fn(); } catch (e) { derniere = e; if (i < TENTATIVES) await new Promise((r) => setTimeout(r, 300 * i)); }
  }
  throw derniere;
}

/**
 * Exécute le workflow pour une alerte. `notifier(execution)` est appelé à
 * chaque changement d'état (diffusion SSE vers le client web).
 */
async function executerWorkflow(alerte, notifier) {
  const debut = Date.now();
  const exec = {
    id: 'WF-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
    patientId: alerte.patient_id,
    alerte: { id: alerte.id, type: alerte.type, gravite: alerte.gravite, message: alerte.message, horodatage: alerte.horodatage },
    statut: 'EN_COURS',
    debut: new Date(debut).toISOString(),
    etapes: [],
    resultat: {},
  };
  notifier(exec);

  // Exécute une étape, la journalise et la diffuse
  async function etape(nom, protocole, fn, { critique = false } = {}) {
    const e = { ordre: exec.etapes.length + 1, nom, protocole, statut: 'EN_COURS', dureeMs: 0, detail: '' };
    exec.etapes.push(e); notifier(exec);
    const t0 = Date.now();
    try {
      const r = await avecReessai(fn);
      e.statut = r && r.ignoree ? 'IGNOREE' : 'OK';
      e.detail = (r && r.detail) || '';
      return r;
    } catch (err) {
      e.statut = 'ECHEC';
      e.detail = err.message;
      if (critique) throw err;
      return null;
    } finally {
      e.dureeMs = Date.now() - t0;
      notifier(exec);
    }
  }

  const pid = alerte.patient_id;
  const r = exec.resultat;
  try {
    await etape('Réception alerte temps réel', 'gRPC', async () => ({
      detail: `${alerte.type} (${alerte.gravite}) : ${alerte.message} — détectée en ${alerte.latence_detection_ms || 0} ms`,
    }));

    r.dossier = await etape('Consultation dossier patient certifié', 'SOAP', async () => {
      const d = await appelSoap('consulterDossierPatient', { identifiantPatient: pid });
      d.allergie = enTableau(d.allergie);
      return { ...d, detail: `${d.prenom} ${d.nom}, groupe ${d.groupeSanguin}, allergies : ${d.allergie.join(', ') || 'aucune'}` };
    }, { critique: true });

    r.droits = await etape('Vérification des droits CNAM', 'SOAP', async () => {
      const d = await appelSoap('verifierDroitsCNAM', { identifiantPatient: pid, codeActe: 'URG' });
      return { ...d, detail: `${d.droitsOuverts ? 'Droits ouverts' : 'Droits FERMÉS'} — ${d.motif}` };
    });

    const vitale = URGENCES_VITALES.has(alerte.type);
    r.ambulance = await etape("Envoi d'une ambulance", 'REST', async () => {
      if (!vitale) return { ignoree: true, detail: 'Pas d\'urgence vitale : ambulance non nécessaire' };
      const i = await appelRest('POST', '/interventions-ambulance', { patientId: pid, motif: alerte.message, gravite: alerte.gravite });
      return { ...i, detail: `${i.ambulanceId} (${i.immatriculation}) en route, arrivée estimée ${i.delaiEstimeMinutes} min` };
    });

    const specialite = SPECIALITE_PAR_ALERTE[alerte.type] || 'URGENCES';
    r.rdv = await etape('Réservation consultation urgente', 'REST', async () => {
      const rdv = await appelRest('POST', '/rendez-vous/urgence', { patientId: pid, specialite, motif: `Suivi urgent : ${alerte.message}` });
      return { ...rdv, detail: `${rdv.id} le ${rdv.date} à ${rdv.heure} avec ${rdv.medecin} (${rdv.specialite})` };
    });

    r.feuille = await etape('Émission feuille de soins certifiée', 'SOAP', async () => {
      if (!r.droits || !r.droits.droitsOuverts) return { ignoree: true, detail: 'Droits fermés : régularisation administrative requise' };
      const actes = [{ lettreCle: 'URG', coefficient: 1, libelle: `Prise en charge urgence ${alerte.type}` }];
      if (r.ambulance && !r.ambulance.ignoree) actes.push({ lettreCle: 'V', coefficient: 1, libelle: 'Intervention au domicile' });
      const { feuille } = await appelSoap('emettreFeuilleDeSoins', {
        identifiantPatient: pid, medecin: 'SAMU - Régulation télésurveillance', etablissement: 'Plateforme Smart Healthcare', actes: { acte: actes },
      });
      return { ...feuille, detail: `${feuille.numeroFeuille} : ${feuille.montantTotal} TND, part CNAM ${feuille.partCNAM} TND (${feuille.tauxApplique} %)` };
    });

    await etape('Passage du patient en risque CRITIQUE', 'GraphQL', async () => {
      await appelGraphQL(MUTATION_RISQUE, { patientId: pid, niveau: 'CRITIQUE' });
      return { detail: 'niveauRisque = CRITIQUE' };
    });

    await etape("Création de la fiche d'intervention", 'GraphQL', async () => {
      const etapes = exec.etapes.map(({ ordre, nom, protocole, statut, dureeMs, detail }) => ({ ordre, nom, protocole, statut, dureeMs, detail }));
      etapes[etapes.length - 1].statut = 'OK';
      const input = {
        id: exec.id,
        patientId: pid,
        alerteId: alerte.id,
        groupeSanguin: r.dossier && r.dossier.groupeSanguin,
        allergies: (r.dossier && r.dossier.allergie) || [],
        couverture: r.droits ? {
          droitsOuverts: r.droits.droitsOuverts, filiere: r.droits.filiere, tauxRemboursement: Number(r.droits.tauxRemboursement),
          matriculeCNAM: r.droits.matriculeCNAM, apci: r.droits.apci, motif: r.droits.motif,
        } : null,
        rendezVous: r.rdv ? { id: r.rdv.id, date: r.rdv.date, heure: r.rdv.heure, medecin: r.rdv.medecin, specialite: r.rdv.specialite } : null,
        ambulance: r.ambulance && !r.ambulance.ignoree ? {
          interventionId: r.ambulance.id, ambulanceId: r.ambulance.ambulanceId, immatriculation: r.ambulance.immatriculation,
          delaiEstimeMinutes: r.ambulance.delaiEstimeMinutes, statut: r.ambulance.statut,
        } : null,
        numeroFeuilleDeSoins: r.feuille && !r.feuille.ignoree ? r.feuille.numeroFeuille : null,
        etapes,
        dureeTotaleMs: Date.now() - debut,
      };
      const data = await appelGraphQL(MUTATION_FICHE, { input });
      return { detail: `Fiche ${data.creerFicheIntervention.id} publiée sur le tableau de bord médical` };
    }, { critique: true });

    exec.statut = exec.etapes.some((e) => e.statut === 'ECHEC') ? 'PARTIEL' : 'TERMINE';
  } catch (err) {
    exec.statut = 'ECHEC';
    exec.erreur = err.message;
  }
  exec.fin = new Date().toISOString();
  exec.dureeTotaleMs = Date.now() - debut;
  notifier(exec);
  return exec;
}

module.exports = { executerWorkflow, URGENCES_VITALES, SPECIALITE_PAR_ALERTE };
