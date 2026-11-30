// Données simulées du système legacy (dossier patient certifié + affiliation CNAM).
// Les identifiants patients (P001...) sont partagés par tous les microservices.

const jour = 24 * 3600 * 1000;
const isoDate = (d) => new Date(d).toISOString().slice(0, 10);

// Barème simulé (TND) des lettres-clés — valeurs pédagogiques, non officielles.
const BAREME = {
  C: { valeur: 45.0, libelle: 'Consultation médecin généraliste' },
  CS: { valeur: 65.0, libelle: 'Consultation médecin spécialiste' },
  V: { valeur: 55.0, libelle: 'Visite à domicile' },
  K: { valeur: 3.5, libelle: 'Acte technique (coefficient K)' },
  Z: { valeur: 2.4, libelle: 'Acte de radiologie (coefficient Z)' },
  B: { valeur: 0.32, libelle: 'Analyse de biologie (coefficient B)' },
  AMI: { valeur: 6.0, libelle: 'Acte infirmier (coefficient AMI)' },
  URG: { valeur: 120.0, libelle: "Forfait prise en charge d'urgence" },
};

// Taux de remboursement par filière (simulés). APCI = prise en charge intégrale.
const TAUX_FILIERE = { PUBLIQUE: 80, PRIVEE: 70, REMBOURSEMENT: 50 };
const PLAFOND_ANNUEL = 600.0; // TND, hors APCI

const maintenant = Date.now();

const PATIENTS = {
  P001: {
    nom: 'Trabelsi', prenom: 'Ahmed', dateNaissance: '1959-03-14', sexe: 'M', cin: '04512378', groupeSanguin: 'A+',
    allergies: ['Pénicilline'], antecedents: [{ date: '2019-06-02', libelle: 'Infarctus du myocarde (stent)' }, { date: '2021-01-20', libelle: 'Insuffisance cardiaque NYHA II' }],
    medecinTraitant: 'Dr. Sami Ben Ali (cardiologue)', adresse: '12 rue Ibn Khaldoun, Ariana',
    cnam: { matricule: '1959031401/00', vignette: 'VG-2026-118734', validite: maintenant + 200 * jour, filiere: 'PUBLIQUE', statut: 'ACTIF', apci: true, codeAPCI: 'APCI-08 Insuffisance cardiaque' },
  },
  P002: {
    nom: 'Ben Salah', prenom: 'Fatma', dateNaissance: '1972-08-05', sexe: 'F', cin: '06723145', groupeSanguin: 'O+',
    allergies: [], antecedents: [{ date: '2015-04-11', libelle: 'Diabète de type 2 diagnostiqué' }],
    medecinTraitant: 'Dr. Ines Kallel (endocrinologue)', adresse: '45 avenue de la Liberté, Tunis',
    cnam: { matricule: '1972080502/01', vignette: 'VG-2026-220981', validite: maintenant + 120 * jour, filiere: 'PUBLIQUE', statut: 'ACTIF', apci: true, codeAPCI: 'APCI-02 Diabète' },
  },
  P003: {
    nom: 'Gharbi', prenom: 'Mohamed', dateNaissance: '1948-11-22', sexe: 'M', cin: '00981254', groupeSanguin: 'B+',
    allergies: ['Aspirine'], antecedents: [{ date: '2018-09-30', libelle: 'Maladie de Parkinson' }, { date: '2025-12-03', libelle: 'Fracture du col du fémur (chute)' }],
    medecinTraitant: 'Dr. Nadia Jlassi (gériatre)', adresse: '3 rue de Marseille, La Marsa',
    cnam: { matricule: '1948112203/00', vignette: 'VG-2026-310442', validite: maintenant + 300 * jour, filiere: 'PUBLIQUE', statut: 'ACTIF', apci: true, codeAPCI: 'APCI-17 Maladie de Parkinson' },
  },
  P004: {
    nom: 'Haddad', prenom: 'Leila', dateNaissance: '1981-02-17', sexe: 'F', cin: '08834512', groupeSanguin: 'AB+',
    allergies: ['Acariens'], antecedents: [{ date: '2016-05-19', libelle: 'BPCO stade 2' }],
    medecinTraitant: 'Dr. Youssef Hamdi (pneumologue)', adresse: '8 rue de Rades, Ben Arous',
    cnam: { matricule: '1981021704/02', vignette: 'VG-2026-412877', validite: maintenant + 90 * jour, filiere: 'REMBOURSEMENT', statut: 'ACTIF', apci: false },
  },
  P005: {
    nom: 'Jaziri', prenom: 'Karim', dateNaissance: '1965-07-09', sexe: 'M', cin: '05219876', groupeSanguin: 'O-',
    allergies: [], antecedents: [{ date: '2022-03-14', libelle: 'Fibrillation atriale paroxystique' }],
    medecinTraitant: 'Dr. Sami Ben Ali (cardiologue)', adresse: '27 cité El Bassatine, Manouba',
    cnam: { matricule: '1965070905/00', vignette: 'VG-2026-509321', validite: maintenant + 150 * jour, filiere: 'PRIVEE', statut: 'ACTIF', apci: false },
  },
  P006: {
    nom: 'Mansouri', prenom: 'Salma', dateNaissance: '1993-12-01', sexe: 'F', cin: '09912034', groupeSanguin: 'A-',
    allergies: ['Iode'], antecedents: [{ date: '2020-10-08', libelle: 'Lupus érythémateux systémique' }],
    medecinTraitant: 'Dr. Amel Gharsalli (interniste)', adresse: '5 rue Hannibal, Carthage',
    // Vignette expirée : démontre le cas « droits fermés » dans le workflow
    cnam: { matricule: '1993120106/01', vignette: 'VG-2025-611008', validite: maintenant - 20 * jour, filiere: 'PUBLIQUE', statut: 'SUSPENDU', apci: false },
  },
  P007: {
    nom: 'Bouazizi', prenom: 'Hédi', dateNaissance: '1954-04-28', sexe: 'M', cin: '02287341', groupeSanguin: 'A+',
    allergies: [], antecedents: [{ date: '2023-07-17', libelle: 'AVC ischémique' }],
    medecinTraitant: 'Dr. Rim Mabrouk (neurologue)', adresse: '14 avenue Habib Bourguiba, Bizerte',
    cnam: { matricule: '1954042807/00', vignette: 'VG-2026-702219', validite: maintenant + 240 * jour, filiere: 'PUBLIQUE', statut: 'ACTIF', apci: true, codeAPCI: 'APCI-20 Séquelles AVC' },
  },
  P008: {
    nom: 'Chebbi', prenom: 'Amira', dateNaissance: '1997-09-16', sexe: 'F', cin: '11234098', groupeSanguin: 'B-',
    allergies: ['Pollen'], antecedents: [{ date: '2012-03-02', libelle: 'Asthme sévère' }],
    medecinTraitant: 'Dr. Youssef Hamdi (pneumologue)', adresse: '9 rue des Orangers, Nabeul',
    cnam: { matricule: '1997091608/01', vignette: 'VG-2026-808765', validite: maintenant + 60 * jour, filiere: 'PRIVEE', statut: 'ACTIF', apci: false },
  },
};

module.exports = { BAREME, TAUX_FILIERE, PLAFOND_ANNUEL, PATIENTS, isoDate, jour };
