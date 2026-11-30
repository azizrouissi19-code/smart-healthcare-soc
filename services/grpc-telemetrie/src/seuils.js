// Règles de détection des seuils critiques (valeurs pédagogiques inspirées
// des seuils d'alerte usuels en télésurveillance ; non destinées à un usage clinique).

const REGLES = [
  {
    type: 'ARRET_CARDIAQUE',
    test: (m) => m.frequence_cardiaque < 30,
    gravite: () => 'CRITIQUE',
    message: (m) => `Suspicion d'arrêt cardiaque : FC = ${m.frequence_cardiaque} bpm`,
  },
  {
    type: 'TACHYCARDIE',
    test: (m) => m.frequence_cardiaque > 120,
    gravite: (m) => (m.frequence_cardiaque > 150 ? 'CRITIQUE' : 'ATTENTION'),
    message: (m) => `Tachycardie : FC = ${m.frequence_cardiaque} bpm`,
  },
  {
    type: 'BRADYCARDIE',
    test: (m) => m.frequence_cardiaque >= 30 && m.frequence_cardiaque < 50,
    gravite: (m) => (m.frequence_cardiaque < 40 ? 'CRITIQUE' : 'ATTENTION'),
    message: (m) => `Bradycardie : FC = ${m.frequence_cardiaque} bpm`,
  },
  {
    type: 'DESATURATION',
    test: (m) => m.spo2 > 0 && m.spo2 < 92,
    gravite: (m) => (m.spo2 < 88 ? 'CRITIQUE' : 'ATTENTION'),
    message: (m) => `Désaturation : SpO2 = ${m.spo2} %`,
  },
  {
    type: 'DETRESSE_RESPIRATOIRE',
    test: (m) => m.frequence_respiratoire > 0 && (m.frequence_respiratoire > 30 || m.frequence_respiratoire < 8),
    gravite: () => 'CRITIQUE',
    message: (m) => `Détresse respiratoire : FR = ${m.frequence_respiratoire} /min`,
  },
  {
    type: 'HYPERTHERMIE',
    test: (m) => m.temperature >= 38.5,
    gravite: (m) => (m.temperature >= 40 ? 'CRITIQUE' : 'ATTENTION'),
    message: (m) => `Hyperthermie : T = ${m.temperature.toFixed(1)} °C`,
  },
  {
    type: 'HYPERTENSION',
    test: (m) => m.tension_systolique >= 160,
    gravite: (m) => (m.tension_systolique >= 180 ? 'CRITIQUE' : 'ATTENTION'),
    message: (m) => `Poussée hypertensive : ${m.tension_systolique}/${m.tension_diastolique} mmHg`,
  },
  {
    type: 'CHUTE',
    test: (m) => m.acceleration_g >= 2.5,
    gravite: () => 'CRITIQUE',
    message: (m) => `Chute détectée : pic d'accélération ${m.acceleration_g.toFixed(1)} g`,
  },
];

const ORDRE_GRAVITE = { INFO: 0, ATTENTION: 1, CRITIQUE: 2 };

/** Retourne la liste des anomalies (type, gravite, message) d'une mesure. */
function analyser(mesure) {
  const anomalies = [];
  for (const regle of REGLES) {
    if (regle.test(mesure)) {
      anomalies.push({ type: regle.type, gravite: regle.gravite(mesure), message: regle.message(mesure) });
    }
  }
  return anomalies;
}

module.exports = { analyser, ORDRE_GRAVITE, REGLES };
