# Smart Healthcare — Plateforme d'hôpital connecté & suivi de santé à domicile

Projet du module **Service Oriented Computing**, 3ᵉ année ingénieur GINF, ENICarthage, 2026-2027.
Réalisé par **Mohamed Aziz Rouissi** et **Mohamed Bouchahda**.

La plateforme intègre **4 microservices interopérables, chacun avec un protocole différent**
(SOAP, REST, GraphQL, gRPC). Un **orchestrateur** les relie dans un processus métier, et une **API Gateway**
sert de point d'entrée unique à un **client web**. Chaque service tourne dans son propre **conteneur Docker**.

---

## 1. Démarrage rapide

### Avec Docker (recommandé)
```bash
docker compose up --build
```
| Accès | URL |
|---|---|
| Client web | http://localhost:3000 |
| API Gateway | http://localhost:8080 (santé : `/health`) |
| Swagger UI (REST) | http://localhost:8080/api/portail/docs/ |
| WSDL (SOAP) | http://localhost:8080/soap/dossier?wsdl |
| SDL / proto | http://localhost:8080/docs/schema.graphql · http://localhost:8080/docs/telemetrie.proto |

### Sans Docker (Node.js ≥ 18)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1   # installe les dépendances puis démarre tout
powershell -ExecutionPolicy Bypass -File scripts\stop-local.ps1    # arrête la plateforme
```

### Comptes de démonstration
| Identifiant | Mot de passe | Rôle | Accès |
|---|---|---|---|
| `dr.benali` | `medecin123` | MEDECIN | toutes les vues |
| `admin` | `admin123` | ADMIN | toutes les vues |
| `P001` | `patient123` | PATIENT | portail patient (ses propres données uniquement) |

### Tests de bout en bout
```bash
node tests/e2e.mjs            # 45 vérifications via la Gateway (sécurité, 4 protocoles, workflow)
```

---

## 2. Architecture

```
                         ┌──────────────────────┐
                         │  Client web  :3000   │  (HTML/JS, nginx)
                         └──────────┬───────────┘
                    HTTP · JWT · SSE│
                         ┌──────────▼───────────┐
                         │  API Gateway  :8080  │  auth JWT, rôles, routage,
                         │                      │  passerelle gRPC→SSE, /health
                         └─┬──────┬──────┬────┬─┘
                           │      │      │    │        ┌────────────────────┐
                           │      │      │    └───────►│ Orchestrateur :8004│
          ┌────────────────┘      │      │             └─┬──┬──┬──┬─────────┘
          ▼                       ▼      ▼               │  │  │  │ (workflow)
 ┌─────────────────┐ ┌──────────────┐ ┌───────────────┐ ┌▼──▼──▼──▼──────────┐
 │ SOAP      :8001 │ │ REST   :8002 │ │ GraphQL :8003 │ │ gRPC       :50051  │
 │ Dossier & CNAM  │ │ Portail/RDV  │ │ Tableau bord  │ │ Télémétrie/alertes │
 └─────────────────┘ └──────────────┘ └───────────────┘ └─────────▲──────────┘
                                                                  │ client streaming
                                                        ┌─────────┴──────────┐
                                                        │ Capteurs IoT simulés│
                                                        └────────────────────┘
```

| Service | Protocole | Rôle | Contrat |
|---|---|---|---|
| `soap-dossier` | SOAP 1.1 (document/literal) | Dossier patient certifié, droits CNAM, feuilles de soins signées | [`dossier-patient.wsdl`](services/soap-dossier/wsdl/dossier-patient.wsdl) |
| `rest-portail` | REST / JSON | Profil patient, créneaux, rendez-vous (CRUD), ordonnances, ambulances | [`openapi.yaml`](services/rest-portail/openapi.yaml) |
| `graphql-dashboard` | GraphQL | Vue médicale sur mesure : dossier consolidé, filtres, agrégations | [`schema.graphql`](services/graphql-dashboard/schema.graphql) |
| `grpc-telemetrie` | gRPC (HTTP/2 + Protobuf) | Flux biométriques IoT, détection de seuils, alertes temps réel | [`telemetrie.proto`](proto/telemetrie.proto) |
| `orchestrateur` | client des 4 | Workflow métier de prise en charge d'une alerte | – |
| `gateway` | HTTP | Point d'entrée unique, sécurité, routage | – |
| `iot-capteur` | client gRPC | 6 capteurs virtuels (1 mesure/s/patient) | – |
| `client-web` | HTTP | Interface médecins / patients / administrateurs | – |

### Pourquoi ce protocole pour ce service ?
- **SOAP** : système institutionnel *legacy* (CNAM). Il impose un contrat strict et typé (XSD : motifs, énumérations de lettres-clés), des erreurs normalisées (SOAP Fault) et des documents certifiés (signature HMAC-SHA256).
- **REST** : ressources simples et CRUD (rendez-vous). Il s'appuie sur la sémantique HTTP (201 + `Location`, 204, 404, 409) et reste facile à consommer par n'importe quel client.
- **GraphQL** : chaque profil (médecin, infirmier, gestionnaire) choisit ses champs. Le dossier complet tient en **une seule requête**, et les agrégations sont faites côté serveur sans surcharger le réseau.
- **gRPC** : télémétrie à haute fréquence et faible latence. Il utilise le *client streaming* (capteur → centrale), le *server streaming* (centrale → abonnés) et la sérialisation binaire Protobuf. La détection d'une alerte prend environ 10 ms.

---

## 3. Partie A : processus métier orchestré

**Prise en charge automatisée d'une alerte médicale à domicile** (`services/orchestrateur/src/workflow.js`) :

| # | Protocole | Étape |
|---|---|---|
| 1 | gRPC | Réception de l'alerte **CRITIQUE** via `SurveillerFlux` (server streaming) |
| 2 | SOAP | `consulterDossierPatient` : groupe sanguin, allergies, antécédents |
| 3 | SOAP | `verifierDroitsCNAM` (acte `URG`) : couverture, taux, APCI |
| 4 | REST | `POST /interventions-ambulance` si urgence vitale (arrêt cardiaque, chute, détresse respiratoire…) |
| 5 | REST | `POST /rendez-vous/urgence` : premier créneau de la spécialité adaptée |
| 6 | SOAP | `emettreFeuilleDeSoins` si les droits sont ouverts, sinon étape ignorée (« régularisation administrative ») |
| 7 | GraphQL | `ajusterNiveauRisque` → CRITIQUE |
| 8 | GraphQL | `creerFicheIntervention` : fiche consolidée affichée sur le tableau de bord du médecin |

Robustesse : chaque étape est réessayée (2 tentatives, délai d'expiration de 5 s). Les étapes critiques (dossier, fiche) font échouer le workflow, les autres le rendent `PARTIEL`. Les alertes du même patient dans une fenêtre de 2 min sont **regroupées** (une seule intervention). La progression est diffusée en temps réel au client (SSE).

**Carte des urgences** : `rest-portail` engage l'ambulance libre la plus proche par la route, puis diffuse la position des véhicules chaque seconde (SSE `/ambulances/flux`). GPS simulé en temps accéléré sur des itinéraires réels pré-calculés (OSRM / OpenStreetMap, `scripts/generer-itineraires.mjs`) ; sans Internet, le réseau routier local remplace le fond de carte.

Le patient **P006** a une vignette CNAM expirée, ce qui permet de montrer l'adaptation du workflow aux droits fermés.

---

## 4. Partie B : API Gateway et déploiement

- **Authentification JWT** (`POST /auth/login`) et **contrôle d'accès par rôle** : un patient n'accède qu'à ses propres rendez-vous et ordonnances, et n'accède ni à GraphQL, ni à SOAP, ni à la télémétrie.
- **Routage** : `/api/portail/*` → REST, `/soap/dossier` → SOAP, `/graphql` → GraphQL, `/api/orchestrateur/*` → orchestrateur.
- **Passerelle gRPC → HTTP** : le navigateur ne parle pas gRPC nativement. La Gateway est donc cliente gRPC et relaie le flux en **Server-Sent Events** (`/api/telemetrie/flux`) ou en JSON (`/injecter`, `/derniere`, `/alertes`).
- Identifiant de corrélation `X-Request-Id`, journalisation, **limitation de débit** (600 req/min), **santé agrégée** (`/health`).
- **Docker** : un `Dockerfile` par microservice (image `node:20-alpine`, utilisateur non root, `HEALTHCHECK`) et `docker-compose.yml` avec réseau interne. La Gateway et le client sont exposés, ainsi que le port gRPC 50051 pour les tests.

---

## 5. Scénario de démonstration (soutenance)

1. Ouvrir http://localhost:3000 et se connecter en **Médecin**.
2. **Architecture & API** : tous les services sont UP, avec les liens vers les 4 contrats.
3. **Télémétrie temps réel** : les 6 patients sont mis à jour chaque seconde (flux gRPC).
4. Injecter un **ARRET_CARDIAQUE** sur P001. La carte passe au rouge et une alerte s'affiche.
5. **Carte des urgences** : l'ambulance la plus proche roule vers P001, puis vers l'hôpital.
   **Orchestration** : les 8 étapes gRPC → SOAP → REST → GraphQL s'exécutent en moins de 0,5 s.
6. **Tableau de bord médical** : P001 est passé en CRITIQUE ; ouvrir son dossier consolidé (une requête GraphQL).
7. **Dossier & assurance CNAM** : `emettreFeuilleDeSoins`, puis afficher les enveloppes XML échangées.
8. **Orchestration** : déclencher sur **P006** pour montrer l'étape *feuille de soins* ignorée (droits fermés).
9. Se reconnecter en **Patient P001**. Seul le portail est visible ; le rendez-vous urgent créé par l'orchestrateur y apparaît.
10. Lancer `node tests/e2e.mjs` : 45/45.

---

## 6. Arborescence

```
SmartHealthcare_SOC/
├── proto/telemetrie.proto            contrat gRPC (partagé)
├── services/
│   ├── soap-dossier/                 SOAP + wsdl/dossier-patient.wsdl
│   ├── rest-portail/                 REST + openapi.yaml (Swagger UI)
│   ├── graphql-dashboard/            GraphQL + schema.graphql
│   ├── grpc-telemetrie/              gRPC (détection de seuils : src/seuils.js)
│   ├── iot-capteur/                  capteurs IoT virtuels
│   ├── orchestrateur/                workflow métier
│   └── gateway/                      API Gateway
├── client/                           client web (HTML/CSS/JS) + nginx
├── docs/Soutenance_SmartHealthcare.pptx  présentation (15 diapositives + notes orateur)
├── docs/Demo_SmartHealthcare.mp4     vidéo de démonstration (3 min 20)
├── docs/captures/                    captures d'écran du client
├── tests/e2e.mjs                     tests de bout en bout
├── scripts/                          démarrage / arrêt sans Docker
└── docker-compose.yml
```

## 7. Limites et perspectives
- Stockage en mémoire, réinitialisé au redémarrage. Une base par service (PostgreSQL, MongoDB, TimescaleDB pour la télémétrie) serait la suite logique.
- WS-Security (UsernameToken, signature XML) côté SOAP ; TLS/mTLS entre services.
- Bus de messages (Kafka, RabbitMQ) pour découpler l'orchestrateur ; saga avec compensation.
- Abonnements GraphQL (WebSocket) en complément du SSE ; client mobile.
- Seuils cliniques et barème CNAM **simulés à but pédagogique**.
