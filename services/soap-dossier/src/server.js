// =====================================================================
//  Service 1 - Dossier Patient Informatisé & Facturation Assurance (SOAP)
// =====================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const soap = require('soap');
const { BAREME, TAUX_FILIERE, PLAFOND_ANNUEL, PATIENTS, isoDate, jour } = require('./donnees');

const PORT = process.env.PORT || 8001;
const CHEMIN = '/ws/dossier';
const ADRESSE_PUBLIQUE = process.env.SOAP_PUBLIC_ADDRESS || `http://localhost:8080/soap/dossier`;
const SECRET_SIGNATURE = process.env.SIGNATURE_SECRET || 'cle-certification-cnam-demo';

const wsdl = fs.readFileSync(path.join(__dirname, '..', 'wsdl', 'dossier-patient.wsdl'), 'utf8')
  .replace('__SOAP_ADDRESS__', ADRESSE_PUBLIQUE);

const feuilles = new Map();      // numeroFeuille -> feuille
const consommation = new Map();  // patient -> TND remboursés dans l'année (hors APCI)
let sequence = 1000;

const arrondi = (x) => Math.round(x * 1000) / 1000; // millimes

function fault(code, message) {
  // SOAP 1.1 Fault : faultcode / faultstring, renvoyé avec HTTP 500 (exigence SOAP 1.1)
  return { Fault: { faultcode: `soap:${code}`, faultstring: message, statusCode: 500 } };
}

function patientOuErreur(id) {
  const p = PATIENTS[id];
  if (!p) throw fault('Client', `Patient inconnu : ${id}`);
  return p;
}

function droits(id, codeActe) {
  const p = patientOuErreur(id);
  const c = p.cnam;
  const vignetteValide = c.validite > Date.now();
  const ouverts = c.statut === 'ACTIF' && vignetteValide;
  const taux = !ouverts ? 0 : c.apci ? 100 : TAUX_FILIERE[c.filiere];
  const consomme = consommation.get(id) || 0;
  let motif;
  if (!vignetteValide) motif = `Vignette ${c.vignette} expirée le ${isoDate(c.validite)} : droits fermés`;
  else if (c.statut !== 'ACTIF') motif = `Affiliation ${c.statut} : droits fermés`;
  else if (c.apci) motif = `${c.codeAPCI} : prise en charge intégrale, sans plafond`;
  else motif = `Filière ${c.filiere} : remboursement à ${taux} % dans la limite du plafond annuel`;
  return {
    identifiantPatient: id,
    nomComplet: `${p.prenom} ${p.nom}`,
    matriculeCNAM: c.matricule,
    codeVignette: c.vignette,
    dateValiditeVignette: isoDate(c.validite),
    filiere: c.filiere,
    statutAffiliation: c.statut,
    droitsOuverts: ouverts,
    apci: c.apci,
    codeAPCI: c.codeAPCI,
    codeActe,
    tauxRemboursement: taux,
    plafondAnnuel: c.apci ? 0 : PLAFOND_ANNUEL,
    consommeAnnuel: arrondi(consomme),
    resteDisponible: c.apci ? 0 : arrondi(Math.max(0, PLAFOND_ANNUEL - consomme)),
    motif,
  };
}

function signer(f) {
  const contenu = `${f.numeroFeuille}|${f.identifiantPatient}|${f.montantTotal}|${f.partCNAM}|${f.dateEmission}`;
  return crypto.createHmac('sha256', SECRET_SIGNATURE).update(contenu).digest('hex');
}

function emettre(id, medecin, etablissement, actes, date = new Date()) {
  const p = patientOuErreur(id);
  if (!actes.length) throw fault('Client', 'Au moins un acte est requis');
  const d = droits(id, actes[0].lettreCle);
  if (!d.droitsOuverts) throw fault('Client', `Droits fermés pour ${id} : ${d.motif}`);

  const lignes = actes.map((a) => {
    const bareme = BAREME[a.lettreCle];
    if (!bareme) throw fault('Client', `Lettre-clé inconnue : ${a.lettreCle}`);
    const coef = Number(a.coefficient) || 1;
    return {
      lettreCle: a.lettreCle, coefficient: coef, libelle: a.libelle || bareme.libelle,
      valeurUnitaire: bareme.valeur, montant: arrondi(coef * bareme.valeur),
    };
  });
  const total = arrondi(lignes.reduce((s, l) => s + l.montant, 0));
  let partCNAM = arrondi((total * d.tauxRemboursement) / 100);
  if (!p.cnam.apci) {
    partCNAM = Math.min(partCNAM, d.resteDisponible);
    consommation.set(id, (consommation.get(id) || 0) + partCNAM);
  }
  const feuille = {
    numeroFeuille: `FS-${date.getFullYear()}-${String(++sequence).padStart(6, '0')}`,
    identifiantPatient: id,
    matriculeCNAM: p.cnam.matricule,
    dateEmission: date.toISOString(),
    medecin, etablissement,
    ligne: lignes,
    montantTotal: total,
    tauxApplique: d.tauxRemboursement,
    partCNAM: arrondi(partCNAM),
    ticketModerateur: arrondi(total - partCNAM),
    statut: 'CERTIFIEE',
  };
  feuille.signatureNumerique = signer(feuille);
  feuilles.set(feuille.numeroFeuille, feuille);
  return feuille;
}

function feuilleOuErreur(numero) {
  const f = feuilles.get(numero);
  if (!f) throw fault('Client', `Feuille de soins inconnue : ${numero}`);
  return f;
}

const asArray = (x) => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);
const log = (...a) => console.log(new Date().toISOString(), '[SOAP]', ...a);

// --- Implémentation des opérations ----------------------------------
const service = {
  DossierPatientService: {
    DossierPatientPort: {
      consulterDossierPatient({ identifiantPatient }) {
        log('consulterDossierPatient', identifiantPatient);
        const p = patientOuErreur(identifiantPatient);
        return {
          identifiantPatient, nom: p.nom, prenom: p.prenom, dateNaissance: p.dateNaissance, sexe: p.sexe,
          cin: p.cin, groupeSanguin: p.groupeSanguin, allergie: p.allergies, antecedent: p.antecedents,
          medecinTraitant: p.medecinTraitant, adresse: p.adresse, dateCertification: new Date().toISOString(),
        };
      },

      verifierDroitsCNAM({ identifiantPatient, codeActe }) {
        log('verifierDroitsCNAM', identifiantPatient, codeActe);
        if (!BAREME[codeActe]) throw fault('Client', `Lettre-clé inconnue : ${codeActe}`);
        return droits(identifiantPatient, codeActe);
      },

      emettreFeuilleDeSoins({ identifiantPatient, medecin, etablissement, actes }) {
        log('emettreFeuilleDeSoins', identifiantPatient);
        const liste = asArray(actes && actes.acte);
        return { feuille: emettre(identifiantPatient, medecin, etablissement, liste) };
      },

      consulterHistorique({ identifiantPatient, dateDebut, dateFin }) {
        log('consulterHistorique', identifiantPatient);
        patientOuErreur(identifiantPatient);
        const debut = dateDebut ? new Date(dateDebut).getTime() : 0;
        const fin = dateFin ? new Date(dateFin).getTime() + jour : Infinity;
        const liste = [...feuilles.values()]
          .filter((f) => f.identifiantPatient === identifiantPatient)
          .filter((f) => { const t = new Date(f.dateEmission).getTime(); return t >= debut && t < fin; })
          .sort((a, b) => b.dateEmission.localeCompare(a.dateEmission));
        return {
          identifiantPatient,
          nombreFeuilles: liste.length,
          totalFacture: arrondi(liste.reduce((s, f) => s + f.montantTotal, 0)),
          totalRembourse: arrondi(liste.reduce((s, f) => s + f.partCNAM, 0)),
          feuille: liste,
        };
      },

      comparerGaranties({ numeroFeuilleA, numeroFeuilleB }) {
        log('comparerGaranties', numeroFeuilleA, numeroFeuilleB);
        const a = feuilleOuErreur(numeroFeuilleA);
        const b = feuilleOuErreur(numeroFeuilleB);
        const tauxEffA = a.montantTotal ? a.partCNAM / a.montantTotal : 0;
        const tauxEffB = b.montantTotal ? b.partCNAM / b.montantTotal : 0;
        const meilleure = tauxEffA === tauxEffB ? 'EQUIVALENTE' : tauxEffA > tauxEffB ? a.numeroFeuille : b.numeroFeuille;
        return {
          feuilleA: a, feuilleB: b,
          ecartMontantTotal: arrondi(b.montantTotal - a.montantTotal),
          ecartPartCNAM: arrondi(b.partCNAM - a.partCNAM),
          ecartTicketModerateur: arrondi(b.ticketModerateur - a.ticketModerateur),
          priseEnChargeLaPlusFavorable: meilleure,
          conclusion: `Taux effectif de prise en charge : ${Math.round(tauxEffA * 100)} % (A) contre ${Math.round(tauxEffB * 100)} % (B)`,
        };
      },

      verifierSignature({ numeroFeuille, signatureNumerique }) {
        const f = feuilleOuErreur(numeroFeuille);
        const valide = signer(f) === signatureNumerique;
        return { numeroFeuille, valide, message: valide ? 'Signature valide : document intègre' : 'Signature invalide : document altéré' };
      },
    },
  },
};

// --- Historique initial (feuilles passées) ---------------------------
function initialiserHistorique() {
  const exemples = [
    ['P001', 'Dr. Sami Ben Ali', 'Hôpital Charles Nicolle', [{ lettreCle: 'CS', coefficient: 1 }, { lettreCle: 'K', coefficient: 15, libelle: 'Électrocardiogramme' }], 95],
    ['P001', 'Dr. Sami Ben Ali', 'Hôpital Charles Nicolle', [{ lettreCle: 'CS', coefficient: 1 }, { lettreCle: 'B', coefficient: 120, libelle: 'Bilan BNP + ionogramme' }], 30],
    ['P002', 'Dr. Ines Kallel', 'Institut National de Nutrition', [{ lettreCle: 'CS', coefficient: 1 }, { lettreCle: 'B', coefficient: 80, libelle: 'HbA1c + glycémie' }], 60],
    ['P003', 'Dr. Nadia Jlassi', 'Hôpital Habib Thameur', [{ lettreCle: 'V', coefficient: 1 }, { lettreCle: 'AMI', coefficient: 4 }], 45],
    ['P003', 'Dr. Nadia Jlassi', 'Hôpital Habib Thameur', [{ lettreCle: 'Z', coefficient: 40, libelle: 'Radiographie du bassin' }], 15],
    ['P004', 'Dr. Youssef Hamdi', 'Hôpital Abderrahmen Mami', [{ lettreCle: 'CS', coefficient: 1 }, { lettreCle: 'K', coefficient: 20, libelle: 'Spirométrie' }], 50],
    ['P005', 'Dr. Sami Ben Ali', 'Clinique Les Jasmins', [{ lettreCle: 'CS', coefficient: 1 }, { lettreCle: 'K', coefficient: 40, libelle: 'Holter ECG 24 h' }], 70],
    ['P005', 'Dr. Sami Ben Ali', 'Hôpital Charles Nicolle', [{ lettreCle: 'CS', coefficient: 1 }, { lettreCle: 'K', coefficient: 40, libelle: 'Holter ECG 24 h' }], 20],
    ['P007', 'Dr. Rim Mabrouk', 'Hôpital Régional de Bizerte', [{ lettreCle: 'CS', coefficient: 1 }, { lettreCle: 'Z', coefficient: 80, libelle: 'IRM cérébrale' }], 40],
    ['P008', 'Dr. Youssef Hamdi', 'Clinique Hannibal', [{ lettreCle: 'C', coefficient: 1 }], 10],
  ];
  for (const [id, med, etab, actes, ilYa] of exemples) emettre(id, med, etab, actes, new Date(Date.now() - ilYa * jour));
  log(`${feuilles.size} feuilles de soins historiques chargées`);
}

// --- Serveur HTTP ----------------------------------------------------
const app = express();
app.get('/health', (req, res) => res.json({ service: 'soap-dossier', statut: 'UP', protocole: 'SOAP 1.1', feuilles: feuilles.size }));
app.listen(PORT, () => {
  const serveur = soap.listen(app, { path: CHEMIN, services: service, xml: wsdl });
  serveur.log = (type, data) => { if (type === 'error') log('erreur', data); };
  initialiserHistorique();
  log(`Service SOAP à l'écoute : http://localhost:${PORT}${CHEMIN}?wsdl`);
});

module.exports = { emettre, droits };
