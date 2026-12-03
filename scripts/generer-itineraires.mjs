// Pré-calcule les itinéraires routiers réels (OSRM / OpenStreetMap) et les enregistre dans
// services/rest-portail/src/carte.json : la démonstration fonctionne ensuite sans Internet.
// Usage : node scripts/generer-itineraires.mjs      (coordonnées fictives, à but pédagogique)
import fs from 'node:fs';

const bases = {
  'AMB-01': [36.8065, 10.1815], 'AMB-02': [36.8625, 10.1956],
  'AMB-03': [36.8782, 10.3247], 'AMB-04': [36.7531, 10.2189],
};
const hopitaux = {
  H01: { nom: 'Hôpital Charles Nicolle', position: [36.8033, 10.1612] },
  H02: { nom: 'Hôpital Mongi Slim', position: [36.8700, 10.2960] },
  H03: { nom: 'Hôpital de Bizerte', position: [37.2780, 9.8640] },
  H04: { nom: 'Hôpital de Nabeul', position: [36.4540, 10.7330] },
};
const patients = {
  P001: { position: [36.8665, 10.1647], hopital: 'H01' }, P002: { position: [36.8150, 10.1817], hopital: 'H01' },
  P003: { position: [36.8890, 10.3220], hopital: 'H02' }, P004: { position: [36.7440, 10.2310], hopital: 'H01' },
  P005: { position: [36.8080, 10.1010], hopital: 'H01' }, P006: { position: [36.8560, 10.3270], hopital: 'H02' },
  P007: { position: [37.2744, 9.8739], hopital: 'H03' }, P008: { position: [36.4510, 10.7360], hopital: 'H04' },
};

// Simplification de Douglas-Peucker (tolérance ≈ 4 m)
function simplifier(pts, tol = 0.00004) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  const dx = b[0] - a[0], dy = b[1] - a[1], n = Math.hypot(dx, dy);
  let max = 0, k = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const ex = pts[i][0] - a[0], ey = pts[i][1] - a[1];
    const d = n ? Math.abs(dx * ey - dy * ex) / n : Math.hypot(ex, ey);
    if (d > max) { max = d; k = i; }
  }
  return max <= tol ? [a, b] : [...simplifier(pts.slice(0, k + 1), tol).slice(0, -1), ...simplifier(pts.slice(k), tol)];
}
async function itineraire(a, b) {
  for (let essai = 1; ; essai++) {
    try {
      const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson`);
      const d = await r.json();
      if (d.code !== 'Ok') throw new Error(d.code || r.status);
      const { geometry, distance, duration } = d.routes[0];
      await new Promise((ok) => setTimeout(ok, 1100)); // respect du serveur public
      return { distance: Math.round(distance), duree: Math.round(duration), points: simplifier(geometry.coordinates.map(([x, y]) => [+y.toFixed(5), +x.toFixed(5)])) };
    } catch (e) { if (essai === 4) throw e; await new Promise((ok) => setTimeout(ok, 3000)); }
  }
}

const trajets = {};
for (const [a, pa] of Object.entries(bases)) for (const [p, x] of Object.entries(patients)) trajets[`${a}>${p}`] = await itineraire(pa, x.position);
for (const [p, x] of Object.entries(patients)) trajets[`${p}>${x.hopital}`] = await itineraire(x.position, hopitaux[x.hopital].position);
for (const [h, x] of Object.entries(hopitaux)) for (const [a, pa] of Object.entries(bases)) trajets[`${h}>${a}`] = await itineraire(x.position, pa);
fs.writeFileSync(new URL('../services/rest-portail/src/carte.json', import.meta.url), JSON.stringify({ bases, hopitaux, patients, trajets }));
for (const [k, t] of Object.entries(trajets)) console.log(k, t.distance, t.duree, t.points.length);
