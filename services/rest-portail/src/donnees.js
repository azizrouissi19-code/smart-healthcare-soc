// Données du portail patient (store en mémoire, réinitialisé au démarrage).

const jour = 24 * 3600 * 1000;
const pad = (n) => String(n).padStart(2, '0');
const dateLocale = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const patients = [
  { id: 'P001', nom: 'Trabelsi', prenom: 'Ahmed', dateNaissance: '1959-03-14', sexe: 'M', telephone: '+216 22 145 789', email: 'ahmed.trabelsi@mail.tn', adresse: '12 rue Ibn Khaldoun, Ariana', contactUrgence: { nom: 'Sonia Trabelsi', lien: 'Épouse', telephone: '+216 98 321 456' } },
  { id: 'P002', nom: 'Ben Salah', prenom: 'Fatma', dateNaissance: '1972-08-05', sexe: 'F', telephone: '+216 55 784 120', email: 'fatma.bensalah@mail.tn', adresse: '45 avenue de la Liberté, Tunis', contactUrgence: { nom: 'Mehdi Ben Salah', lien: 'Fils', telephone: '+216 50 112 233' } },
  { id: 'P003', nom: 'Gharbi', prenom: 'Mohamed', dateNaissance: '1948-11-22', sexe: 'M', telephone: '+216 71 740 112', email: 'm.gharbi@mail.tn', adresse: '3 rue de Marseille, La Marsa', contactUrgence: { nom: 'Rania Gharbi', lien: 'Fille', telephone: '+216 97 654 321' } },
  { id: 'P004', nom: 'Haddad', prenom: 'Leila', dateNaissance: '1981-02-17', sexe: 'F', telephone: '+216 29 330 875', email: 'leila.haddad@mail.tn', adresse: '8 rue de Rades, Ben Arous', contactUrgence: { nom: 'Nabil Haddad', lien: 'Époux', telephone: '+216 24 908 776' } },
  { id: 'P005', nom: 'Jaziri', prenom: 'Karim', dateNaissance: '1965-07-09', sexe: 'M', telephone: '+216 52 610 447', email: 'karim.jaziri@mail.tn', adresse: '27 cité El Bassatine, Manouba', contactUrgence: { nom: 'Hela Jaziri', lien: 'Épouse', telephone: '+216 53 228 190' } },
  { id: 'P006', nom: 'Mansouri', prenom: 'Salma', dateNaissance: '1993-12-01', sexe: 'F', telephone: '+216 93 501 662', email: 'salma.mansouri@mail.tn', adresse: '5 rue Hannibal, Carthage', contactUrgence: { nom: 'Ali Mansouri', lien: 'Père', telephone: '+216 98 777 120' } },
  { id: 'P007', nom: 'Bouazizi', prenom: 'Hédi', dateNaissance: '1954-04-28', sexe: 'M', telephone: '+216 72 431 900', email: 'hedi.bouazizi@mail.tn', adresse: '14 avenue Habib Bourguiba, Bizerte', contactUrgence: { nom: 'Mouna Bouazizi', lien: 'Fille', telephone: '+216 26 450 318' } },
  { id: 'P008', nom: 'Chebbi', prenom: 'Amira', dateNaissance: '1997-09-16', sexe: 'F', telephone: '+216 58 902 334', email: 'amira.chebbi@mail.tn', adresse: '9 rue des Orangers, Nabeul', contactUrgence: { nom: 'Lotfi Chebbi', lien: 'Père', telephone: '+216 21 667 054' } },
];

const medecins = [
  { id: 'M01', nom: 'Dr. Sami Ben Ali', specialite: 'CARDIOLOGIE', etablissement: 'Hôpital Charles Nicolle' },
  { id: 'M02', nom: 'Dr. Ines Kallel', specialite: 'ENDOCRINOLOGIE', etablissement: 'Institut National de Nutrition' },
  { id: 'M03', nom: 'Dr. Nadia Jlassi', specialite: 'GERIATRIE', etablissement: 'Hôpital Habib Thameur' },
  { id: 'M04', nom: 'Dr. Youssef Hamdi', specialite: 'PNEUMOLOGIE', etablissement: 'Hôpital Abderrahmen Mami' },
  { id: 'M05', nom: 'Dr. Amel Gharsalli', specialite: 'MEDECINE_INTERNE', etablissement: 'Hôpital La Rabta' },
  { id: 'M06', nom: 'Dr. Rim Mabrouk', specialite: 'NEUROLOGIE', etablissement: 'Institut National de Neurologie' },
  { id: 'M07', nom: 'Dr. Walid Sassi', specialite: 'URGENCES', etablissement: 'SAMU 01 - Hôpital Charles Nicolle' },
];

/** Génère les créneaux : consultations 09:00-12:00 (30 min) sur 7 jours ; urgences toutes les heures sur 3 jours. */
function genererCreneaux() {
  const creneaux = [];
  let n = 1;
  const debut = new Date(); debut.setHours(0, 0, 0, 0);
  for (const m of medecins) {
    if (m.specialite === 'URGENCES') {
      const t0 = new Date(); t0.setMinutes(0, 0, 0);
      for (let h = 1; h <= 72; h++) {
        const d = new Date(t0.getTime() + h * 3600 * 1000);
        creneaux.push({ id: `C${String(n++).padStart(4, '0')}`, medecinId: m.id, specialite: m.specialite, date: dateLocale(d), heure: `${pad(d.getHours())}:00`, duree: 30, disponible: true });
      }
      continue;
    }
    for (let j = 1; j <= 7; j++) {
      const d = new Date(debut.getTime() + j * jour);
      if (d.getDay() === 0) continue; // pas de consultation le dimanche
      for (let min = 9 * 60; min < 12 * 60; min += 30) {
        creneaux.push({ id: `C${String(n++).padStart(4, '0')}`, medecinId: m.id, specialite: m.specialite, date: dateLocale(d), heure: `${pad(Math.floor(min / 60))}:${pad(min % 60)}`, duree: 30, disponible: true });
      }
    }
  }
  return creneaux;
}

const ordonnances = [
  { id: 'ORD-0001', patientId: 'P001', medecinId: 'M01', date: '2026-10-28', statut: 'ACTIVE', lignes: [{ medicament: 'Bisoprolol 5 mg', posologie: '1 comprimé le matin', duree: '90 jours' }, { medicament: 'Furosémide 40 mg', posologie: '1 comprimé le matin', duree: '90 jours' }, { medicament: 'Ramipril 5 mg', posologie: '1 comprimé le soir', duree: '90 jours' }] },
  { id: 'ORD-0002', patientId: 'P001', medecinId: 'M01', date: '2026-06-12', statut: 'EXPIREE', lignes: [{ medicament: 'Atorvastatine 40 mg', posologie: '1 comprimé le soir', duree: '120 jours' }] },
  { id: 'ORD-0003', patientId: 'P002', medecinId: 'M02', date: '2026-10-01', statut: 'ACTIVE', lignes: [{ medicament: 'Metformine 1000 mg', posologie: '1 comprimé matin et soir', duree: '90 jours' }, { medicament: 'Gliclazide 60 mg', posologie: '1 comprimé le matin', duree: '90 jours' }] },
  { id: 'ORD-0004', patientId: 'P003', medecinId: 'M03', date: '2026-09-15', statut: 'ACTIVE', lignes: [{ medicament: 'Lévodopa/Carbidopa 100/25 mg', posologie: '1 comprimé 3 fois par jour', duree: '180 jours' }, { medicament: 'Vitamine D 100 000 UI', posologie: '1 ampoule par mois', duree: '6 mois' }] },
  { id: 'ORD-0005', patientId: 'P004', medecinId: 'M04', date: '2026-11-02', statut: 'ACTIVE', lignes: [{ medicament: 'Tiotropium 18 µg', posologie: '1 inhalation par jour', duree: '90 jours' }, { medicament: 'Salbutamol 100 µg', posologie: 'si besoin, max 8 bouffées/jour', duree: '90 jours' }] },
  { id: 'ORD-0006', patientId: 'P005', medecinId: 'M01', date: '2026-10-19', statut: 'ACTIVE', lignes: [{ medicament: 'Apixaban 5 mg', posologie: '1 comprimé matin et soir', duree: '90 jours' }, { medicament: 'Flécaïnide 100 mg', posologie: '1 comprimé matin et soir', duree: '90 jours' }] },
  { id: 'ORD-0007', patientId: 'P006', medecinId: 'M05', date: '2026-08-30', statut: 'ACTIVE', lignes: [{ medicament: 'Hydroxychloroquine 200 mg', posologie: '2 comprimés par jour', duree: '180 jours' }] },
  { id: 'ORD-0008', patientId: 'P007', medecinId: 'M06', date: '2026-07-21', statut: 'ACTIVE', lignes: [{ medicament: 'Clopidogrel 75 mg', posologie: '1 comprimé par jour', duree: '180 jours' }] },
  { id: 'ORD-0009', patientId: 'P008', medecinId: 'M04', date: '2026-11-10', statut: 'ACTIVE', lignes: [{ medicament: 'Budésonide/Formotérol 200/6', posologie: '2 inhalations matin et soir', duree: '90 jours' }] },
];

const ambulances = [
  { id: 'AMB-01', immatriculation: '215 TU 4471', type: 'SMUR', base: 'Tunis Centre', statut: 'DISPONIBLE' },
  { id: 'AMB-02', immatriculation: '219 TU 1088', type: 'SMUR', base: 'Ariana', statut: 'DISPONIBLE' },
  { id: 'AMB-03', immatriculation: '208 TU 9315', type: 'Ambulance de transport', base: 'La Marsa', statut: 'DISPONIBLE' },
  { id: 'AMB-04', immatriculation: '221 TU 3702', type: 'SMUR', base: 'Ben Arous', statut: 'DISPONIBLE' },
];

module.exports = { patients, medecins, ordonnances, ambulances, genererCreneaux, dateLocale };
