// Données cliniques du tableau de bord (store en mémoire).

const patients = [
  { id: 'P001', nom: 'Trabelsi', prenom: 'Ahmed', dateNaissance: '1959-03-14', sexe: 'M', service: 'CARDIOLOGIE', pathologies: ['Insuffisance cardiaque', 'Hypertension artérielle'], niveauRisque: 'ELEVE', medecinReferent: 'Dr. Sami Ben Ali', suiviADomicile: true, adresse: 'Ariana' },
  { id: 'P002', nom: 'Ben Salah', prenom: 'Fatma', dateNaissance: '1972-08-05', sexe: 'F', service: 'ENDOCRINOLOGIE', pathologies: ['Diabète de type 2'], niveauRisque: 'MOYEN', medecinReferent: 'Dr. Ines Kallel', suiviADomicile: true, adresse: 'Tunis' },
  { id: 'P003', nom: 'Gharbi', prenom: 'Mohamed', dateNaissance: '1948-11-22', sexe: 'M', service: 'GERIATRIE', pathologies: ['Maladie de Parkinson', 'Risque de chute'], niveauRisque: 'ELEVE', medecinReferent: 'Dr. Nadia Jlassi', suiviADomicile: true, adresse: 'La Marsa' },
  { id: 'P004', nom: 'Haddad', prenom: 'Leila', dateNaissance: '1981-02-17', sexe: 'F', service: 'PNEUMOLOGIE', pathologies: ['BPCO', 'Asthme'], niveauRisque: 'MOYEN', medecinReferent: 'Dr. Youssef Hamdi', suiviADomicile: true, adresse: 'Ben Arous' },
  { id: 'P005', nom: 'Jaziri', prenom: 'Karim', dateNaissance: '1965-07-09', sexe: 'M', service: 'CARDIOLOGIE', pathologies: ['Fibrillation atriale'], niveauRisque: 'ELEVE', medecinReferent: 'Dr. Sami Ben Ali', suiviADomicile: true, adresse: 'Manouba' },
  { id: 'P006', nom: 'Mansouri', prenom: 'Salma', dateNaissance: '1993-12-01', sexe: 'F', service: 'MEDECINE_INTERNE', pathologies: ['Lupus érythémateux systémique'], niveauRisque: 'FAIBLE', medecinReferent: 'Dr. Amel Gharsalli', suiviADomicile: true, adresse: 'Carthage' },
  { id: 'P007', nom: 'Bouazizi', prenom: 'Hédi', dateNaissance: '1954-04-28', sexe: 'M', service: 'NEUROLOGIE', pathologies: ['Séquelles AVC', 'Hypertension artérielle'], niveauRisque: 'MOYEN', medecinReferent: 'Dr. Rim Mabrouk', suiviADomicile: false, adresse: 'Bizerte' },
  { id: 'P008', nom: 'Chebbi', prenom: 'Amira', dateNaissance: '1997-09-16', sexe: 'F', service: 'PNEUMOLOGIE', pathologies: ['Asthme sévère'], niveauRisque: 'FAIBLE', medecinReferent: 'Dr. Youssef Hamdi', suiviADomicile: false, adresse: 'Nabeul' },
];

const traitements = {
  P001: [{ medicament: 'Bisoprolol', dosage: '5 mg', frequence: '1/jour', depuis: '2021-01-20' }, { medicament: 'Furosémide', dosage: '40 mg', frequence: '1/jour', depuis: '2021-01-20' }, { medicament: 'Ramipril', dosage: '5 mg', frequence: '1/jour', depuis: '2022-04-11' }],
  P002: [{ medicament: 'Metformine', dosage: '1000 mg', frequence: '2/jour', depuis: '2015-04-11' }, { medicament: 'Gliclazide', dosage: '60 mg', frequence: '1/jour', depuis: '2023-02-01' }],
  P003: [{ medicament: 'Lévodopa/Carbidopa', dosage: '100/25 mg', frequence: '3/jour', depuis: '2018-09-30' }, { medicament: 'Vitamine D', dosage: '100 000 UI', frequence: '1/mois', depuis: '2025-12-10' }],
  P004: [{ medicament: 'Tiotropium', dosage: '18 µg', frequence: '1/jour', depuis: '2016-05-19' }, { medicament: 'Salbutamol', dosage: '100 µg', frequence: 'si besoin', depuis: '2016-05-19' }],
  P005: [{ medicament: 'Apixaban', dosage: '5 mg', frequence: '2/jour', depuis: '2022-03-14' }, { medicament: 'Flécaïnide', dosage: '100 mg', frequence: '2/jour', depuis: '2022-03-14' }],
  P006: [{ medicament: 'Hydroxychloroquine', dosage: '200 mg', frequence: '2/jour', depuis: '2020-10-08' }],
  P007: [{ medicament: 'Clopidogrel', dosage: '75 mg', frequence: '1/jour', depuis: '2023-07-17' }, { medicament: 'Amlodipine', dosage: '5 mg', frequence: '1/jour', depuis: '2023-07-17' }],
  P008: [{ medicament: 'Budésonide/Formotérol', dosage: '200/6 µg', frequence: '2/jour', depuis: '2012-03-02' }],
};

// Générateur pseudo-aléatoire déterministe : historique identique à chaque démarrage
function prng(graine) {
  let s = graine;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

const MODELES_SOINS = [
  { type: 'CONSULTATION', description: 'Consultation de suivi', cout: 65 },
  { type: 'EXAMEN', description: 'Bilan biologique', cout: 38 },
  { type: 'EXAMEN', description: 'Imagerie de contrôle', cout: 120 },
  { type: 'TELESURVEILLANCE', description: 'Revue mensuelle des données de télésurveillance', cout: 25 },
  { type: 'HOSPITALISATION', description: 'Hospitalisation de jour', cout: 420 },
  { type: 'URGENCE', description: 'Passage aux urgences', cout: 120 },
];

function genererSoins() {
  const soins = {};
  patients.forEach((p, i) => {
    const alea = prng(1000 + i * 77);
    const n = 10 + Math.floor(alea() * 15);
    soins[p.id] = Array.from({ length: n }, () => {
      const m = MODELES_SOINS[Math.floor(alea() * (alea() < 0.85 ? 4 : MODELES_SOINS.length))];
      const date = new Date(Date.now() - Math.floor(alea() * 730) * 86400000).toISOString().slice(0, 10);
      return { date, type: m.type, description: m.description, cout: Math.round(m.cout * (0.8 + alea() * 0.4)) };
    }).sort((a, b) => b.date.localeCompare(a.date));
  });
  return soins;
}

module.exports = { patients, traitements, soins: genererSoins() };
