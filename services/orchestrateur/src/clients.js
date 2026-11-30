// Clients des 4 microservices utilisés par l'orchestrateur.
const path = require('path');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const soap = require('soap');

const CFG = {
  grpc: process.env.GRPC_TARGET || 'localhost:50051',
  soapWsdl: process.env.SOAP_WSDL || 'http://localhost:8001/ws/dossier?wsdl',
  soapEndpoint: process.env.SOAP_ENDPOINT || 'http://localhost:8001/ws/dossier',
  rest: process.env.REST_URL || 'http://localhost:8002/api/v1',
  graphql: process.env.GRAPHQL_URL || 'http://localhost:8003/graphql',
  proto: process.env.PROTO_PATH || path.join(__dirname, '..', '..', '..', 'proto', 'telemetrie.proto'),
  timeoutMs: Number(process.env.TIMEOUT_MS || 5000),
};

// ---------- gRPC ----------
const def = protoLoader.loadSync(CFG.proto, { keepCase: true, longs: Number, enums: String, defaults: true, oneofs: true });
const pkg = grpc.loadPackageDefinition(def).smarthealth.telemetrie;
const telemetrie = new pkg.TelemetrieMedicale(CFG.grpc, grpc.credentials.createInsecure());

// ---------- SOAP ----------
let clientSoap = null;
async function soapClient() {
  if (!clientSoap) {
    clientSoap = await soap.createClientAsync(CFG.soapWsdl, { endpoint: CFG.soapEndpoint, wsdl_options: { timeout: CFG.timeoutMs } });
  }
  return clientSoap;
}
async function appelSoap(operation, args) {
  const c = await soapClient();
  try {
    const [resultat] = await c[`${operation}Async`](args, { timeout: CFG.timeoutMs });
    return resultat;
  } catch (e) {
    const faute = e.root && e.root.Envelope && e.root.Envelope.Body && e.root.Envelope.Body.Fault;
    throw new Error(faute ? `SOAP Fault ${faute.faultcode} : ${faute.faultstring}` : e.message);
  }
}

// ---------- REST ----------
async function appelRest(methode, chemin, corps) {
  const res = await fetch(`${CFG.rest}${chemin}`, {
    method: methode,
    headers: { 'Content-Type': 'application/json' },
    body: corps ? JSON.stringify(corps) : undefined,
    signal: AbortSignal.timeout(CFG.timeoutMs),
  });
  const json = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(`REST ${res.status} : ${json && json.erreur ? json.erreur.message : res.statusText}`);
  return json;
}

// ---------- GraphQL ----------
async function appelGraphQL(query, variables) {
  const res = await fetch(CFG.graphql, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-utilisateur': 'orchestrateur' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(CFG.timeoutMs),
  });
  const json = await res.json();
  if (json.errors && json.errors.length) throw new Error(`GraphQL : ${json.errors.map((e) => e.message).join('; ')}`);
  return json.data;
}

const enTableau = (x) => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);

module.exports = { CFG, telemetrie, appelSoap, appelRest, appelGraphQL, enTableau };
