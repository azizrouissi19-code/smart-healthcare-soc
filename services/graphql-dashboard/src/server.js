// =====================================================================
//  Service 3 - Tableau de bord médical & consolidation de santé (GraphQL)
// =====================================================================
const fs = require('fs');
const path = require('path');
const { ApolloServer } = require('@apollo/server');
const { expressMiddleware } = require('@apollo/server/express4');
const express = require('express');
const cors = require('cors');
const { GraphQLError } = require('graphql');
const d = require('./donnees');

const PORT = Number(process.env.PORT || 8003);
const typeDefs = fs.readFileSync(path.join(__dirname, '..', 'schema.graphql'), 'utf8');

const ORDRE_GRAVITE = { INFO: 0, ATTENTION: 1, CRITIQUE: 2 };
const MAX_CONSTANTES = 200;

const store = {
  patients: d.patients,
  traitements: d.traitements,
  soins: d.soins,
  constantes: new Map(),   // patientId -> [ConstanteVitale] (plus récente en premier)
  alertes: [],             // plus récente en premier
  fiches: [],
};

const introuvable = (quoi, id) => new GraphQLError(`${quoi} introuvable : ${id}`, { extensions: { code: 'NOT_FOUND' } });
function patientOuErreur(id) {
  const p = store.patients.find((x) => x.id === id);
  if (!p) throw introuvable('Patient', id);
  return p;
}
function age(dateNaissance) {
  const n = new Date(dateNaissance); const a = new Date();
  let r = a.getFullYear() - n.getFullYear();
  if (a < new Date(a.getFullYear(), n.getMonth(), n.getDate())) r--;
  return r;
}
const normaliser = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const resolvers = {
  Query: {
    patients: (_, { filtre = {} }) => store.patients.filter((p) => {
      if (filtre.service && p.service !== filtre.service) return false;
      if (filtre.niveauRisque && filtre.niveauRisque.length && !filtre.niveauRisque.includes(p.niveauRisque)) return false;
      if (filtre.suiviADomicile !== undefined && filtre.suiviADomicile !== null && p.suiviADomicile !== filtre.suiviADomicile) return false;
      if (filtre.pathologie && !p.pathologies.some((x) => normaliser(x).includes(normaliser(filtre.pathologie)))) return false;
      if (filtre.recherche && !normaliser(`${p.id} ${p.prenom} ${p.nom}`).includes(normaliser(filtre.recherche))) return false;
      return true;
    }),
    patient: (_, { id }) => store.patients.find((p) => p.id === id) || null,
    alertesRecentes: (_, { limite, graviteMin }) => store.alertes.filter((a) => ORDRE_GRAVITE[a.gravite] >= ORDRE_GRAVITE[graviteMin]).slice(0, limite),
    fichesIntervention: (_, { statut, limite }) => store.fiches.filter((f) => !statut || f.statut === statut).slice(0, limite),
    ficheIntervention: (_, { id }) => store.fiches.find((f) => f.id === id) || null,
    statistiques: () => {
      const compter = (cle) => Object.entries(store.patients.reduce((acc, p) => ({ ...acc, [p[cle]]: (acc[p[cle]] || 0) + 1 }), {}))
        .map(([k, n]) => ({ cle: k, nombre: n }));
      const ilYaUneHeure = Date.now() - 3600 * 1000;
      const recentes = store.alertes.filter((a) => new Date(a.horodatage).getTime() > ilYaUneHeure);
      return {
        totalPatients: store.patients.length,
        patientsSuivisADomicile: store.patients.filter((p) => p.suiviADomicile).length,
        parNiveauRisque: compter('niveauRisque'),
        parService: compter('service'),
        alertesDerniereHeure: recentes.length,
        alertesCritiquesDerniereHeure: recentes.filter((a) => a.gravite === 'CRITIQUE').length,
        interventionsOuvertes: store.fiches.filter((f) => f.statut !== 'CLOTUREE').length,
      };
    },
  },

  Patient: {
    nomComplet: (p) => `${p.prenom} ${p.nom}`,
    age: (p) => age(p.dateNaissance),
    derniereConstante: (p) => (store.constantes.get(p.id) || [])[0] || null,
    constantes: (p, { limite }) => (store.constantes.get(p.id) || []).slice(0, limite),
    alertes: (p, { limite, graviteMin }) => store.alertes
      .filter((a) => a.patientId === p.id && ORDRE_GRAVITE[a.gravite] >= ORDRE_GRAVITE[graviteMin]).slice(0, limite),
    traitementEnCours: (p) => store.traitements[p.id] || [],
    historiqueSoins: (p, { type, depuis, limite }) => (store.soins[p.id] || [])
      .filter((s) => !type || s.type === type)
      .filter((s) => !depuis || s.date >= depuis)
      .slice(0, limite),
    agregationSoins: (p, { par }) => {
      const groupes = new Map();
      for (const s of store.soins[p.id] || []) {
        const cle = par === 'TYPE' ? s.type : par === 'ANNEE' ? s.date.slice(0, 4) : s.date.slice(0, 7);
        const g = groupes.get(cle) || { cle, nombre: 0, coutTotal: 0 };
        g.nombre++; g.coutTotal += s.cout;
        groupes.set(cle, g);
      }
      return [...groupes.values()].sort((a, b) => b.cle.localeCompare(a.cle));
    },
    interventions: (p) => store.fiches.filter((f) => f.patientId === p.id),
  },

  Alerte: { patient: (a) => patientOuErreur(a.patientId) },

  FicheIntervention: {
    patient: (f) => patientOuErreur(f.patientId),
    alerte: (f) => store.alertes.find((a) => a.id === f.alerteId) || null,
    allergies: (f) => f.allergies || [],
  },

  Mutation: {
    enregistrerConstantes: (_, { patientId, constante }) => {
      patientOuErreur(patientId);
      const c = { ...constante, horodatage: constante.horodatage || new Date().toISOString() };
      const liste = store.constantes.get(patientId) || [];
      liste.unshift(c);
      if (liste.length > MAX_CONSTANTES) liste.pop();
      store.constantes.set(patientId, liste);
      return c;
    },
    enregistrerAlerte: (_, { patientId, alerte }) => {
      patientOuErreur(patientId);
      const existante = store.alertes.find((a) => a.id === alerte.id);
      if (existante) return existante; // idempotent
      const a = { ...alerte, patientId, horodatage: alerte.horodatage || new Date().toISOString() };
      store.alertes.unshift(a);
      if (store.alertes.length > 1000) store.alertes.pop();
      return a;
    },
    ajusterNiveauRisque: (_, { patientId, niveau }) => {
      const p = patientOuErreur(patientId);
      p.niveauRisque = niveau;
      return p;
    },
    creerFicheIntervention: (_, { input }) => {
      patientOuErreur(input.patientId);
      const fiche = { ...input, statut: 'OUVERTE', creeLe: new Date().toISOString() };
      store.fiches.unshift(fiche);
      console.log(new Date().toISOString(), '[GraphQL] fiche d\'intervention créée', fiche.id, fiche.patientId);
      return fiche;
    },
    changerStatutIntervention: (_, { id, statut }) => {
      const f = store.fiches.find((x) => x.id === id);
      if (!f) throw introuvable("Fiche d'intervention", id);
      f.statut = statut;
      return f;
    },
  },
};

async function main() {
  const server = new ApolloServer({ typeDefs, resolvers, introspection: true });
  await server.start();
  const app = express();
  app.get('/health', (req, res) => res.json({ service: 'graphql-dashboard', statut: 'UP', protocole: 'GraphQL', fiches: store.fiches.length, alertes: store.alertes.length }));
  app.get('/schema.graphql', (req, res) => res.type('text/plain').send(typeDefs));
  app.use('/graphql', cors(), express.json({ limit: '1mb' }), expressMiddleware(server, {
    context: async ({ req }) => ({ utilisateur: req.headers['x-utilisateur'] || null }),
  }));
  app.listen(PORT, () => console.log(`[GraphQL] Tableau de bord médical à l'écoute : http://localhost:${PORT}/graphql`));
}
main().catch((e) => { console.error(e); process.exit(1); });
