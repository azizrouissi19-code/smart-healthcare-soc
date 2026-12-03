// =====================================================================
//  Carte des urgences : suivi en temps réel des ambulances (REST + SSE)
//  Positions reçues chaque seconde, mouvement interpolé entre deux positions.
//  Fond OpenStreetMap ; hors ligne, le réseau routier local est dessiné.
// =====================================================================
const PHASES_UI = {
  A_LA_BASE: ['Disponible', '#2e7d32'], EN_ROUTE: ['En route vers le patient', '#c62828'], SUR_PLACE: ['Sur place', '#b26a00'],
  TRANSPORT: ["Transport vers l'hôpital", '#1f6fd1'], RETOUR: ['Retour à la base', '#5b6b77'],
};
const carteUI = { carte: null };

function fermerCarte() {
  if (!carteUI.carte) return;
  carteUI.ferme = true;
  if (carteUI.sse) carteUI.sse.close();
  cancelAnimationFrame(carteUI.raf);
  carteUI.carte.remove();
  Object.assign(carteUI, { carte: null, sse: null });
}
const icone = (classe, contenu, taille) => L.divIcon({ className: '', html: `<div class="mk ${classe}">${contenu}</div>`, iconSize: [taille, taille], iconAnchor: [taille / 2, taille / 2] });
const SVG_AMBULANCE = '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M2 6h12v3h4l4 4v5h-2.2a2.8 2.8 0 0 1-5.6 0H9.8a2.8 2.8 0 0 1-5.6 0H2z"/><path fill="#fff" d="M7 8h2v2h2v2H9v2H7v-2H5v-2h2zM15.5 10.5h2l2.2 2.3h-4.2z"/><circle cx="7" cy="18" r="1.6" fill="#fff"/><circle cx="17" cy="18" r="1.6" fill="#fff"/></svg>';

vues.carte = async () => {
  $('#contenu').innerHTML = `
    <div class="grille g-carte">
      <div class="carte carte-map"><div class="carte-entete"><h2>Suivi des véhicules d'urgence ${proto('REST')}</h2><span class="muted" id="carte-info">connexion au flux…</span></div>
        <div id="map"></div>
        <div class="legende">${Object.values(PHASES_UI).map(([t, c]) => `<span><i style="background:${c}"></i>${t}</span>`).join('')}</div></div>
      <div class="carte"><div class="carte-entete"><h2>Flotte</h2><button class="btn btn-petit" id="carte-tout">Voir tout</button></div>
        <form class="ligne" id="carte-incident" style="margin-bottom:14px"><label>Simuler un arrêt cardiaque<select name="patientId">${SUIVIS.map((id) => `<option value="${id}">${id} — ${esc(nomPatient(id))}</option>`).join('')}</select></label>
          <button class="btn btn-danger">Alerter</button></form>
        <div class="flotte" id="flotte"></div></div>
    </div>`;
  const ref = await api('/api/portail/carte');
  if (etat.vue !== 'carte' || !$('#map')) return; // vue quittée pendant le chargement
  fermerCarte();
  const map = L.map('map', { zoomControl: true, preferCanvas: false });
  Object.assign(carteUI, { carte: map, ferme: false, ref, vehicules: {}, trajets: {}, suivi: null, domiciles: {}, phases: {} });
  const tout = L.latLngBounds([...Object.values(ref.bases), ...SUIVIS.map((id) => ref.patients[id].position), ref.hopitaux.H01.position, ref.hopitaux.H02.position]);
  const vueGenerale = () => map.fitBounds(tout, { padding: [40, 40] });
  vueGenerale();

  // Fond de carte, avec repli sur le réseau routier local si Internet est absent
  const fond = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  let repli = false;
  fond.on('tileerror', async () => {
    if (repli) return; repli = true;
    const { reseau } = await api('/api/portail/carte?reseau=true').catch(() => ({ reseau: [] }));
    if (carteUI.carte === map) L.polyline(reseau, { color: '#b8c5cd', weight: 3, interactive: false }).addTo(map).bringToBack();
  });

  Object.values(ref.hopitaux).forEach((h) => L.marker(h.position, { icon: icone('hopital', 'H', 28) }).addTo(map).bindTooltip(esc(h.nom)));
  Object.entries(ref.patients).forEach(([id, p]) => {
    carteUI.domiciles[id] = L.marker(p.position, { icon: icone('domicile', id, 34) }).addTo(map).bindTooltip(`${esc(nomPatient(id))} (domicile)`);
  });
  $('#carte-tout').addEventListener('click', () => { carteUI.suivi = null; vueGenerale(); });
  map.on('dragstart', () => { carteUI.suivi = null; });
  $('#carte-incident').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = e.target.querySelector('button'); b.disabled = true;
    try { await api('/api/telemetrie/injecter', { methode: 'POST', corps: { patientId: new FormData(e.target).get('patientId'), incident: 'ARRET_CARDIAQUE' } }); } catch (err) { toast(esc(err.message), 'erreur'); }
    b.disabled = false;
  });
  // Un seul écouteur : la liste est redessinée chaque seconde
  $('#flotte').addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-amb]'); if (!el) return;
    carteUI.suivi = el.dataset.amb;
    map.setView(carteUI.vehicules[el.dataset.amb].marqueur.getLatLng(), 15);
  });

  const es = new EventSource(`${GW}/api/portail/ambulances/flux?token=${encodeURIComponent(etat.token)}`);
  carteUI.sse = es;
  es.addEventListener('positions', (e) => recevoirPositions(JSON.parse(e.data)));
  es.onerror = () => { const i = $('#carte-info'); if (i) i.textContent = 'flux interrompu, reconnexion…'; };
  const animer = () => {
    if (carteUI.ferme) return;
    const t = performance.now();
    for (const [id, v] of Object.entries(carteUI.vehicules)) {
      const f = Math.min((t - v.t0) / 1000, 1);
      const p = [v.de[0] + (v.vers[0] - v.de[0]) * f, v.de[1] + (v.vers[1] - v.de[1]) * f];
      v.marqueur.setLatLng(p);
      if (carteUI.suivi === id) map.panTo(p, { animate: false });
    }
    carteUI.raf = requestAnimationFrame(animer);
  };
  carteUI.raf = requestAnimationFrame(animer);
};

async function tracerItineraire(a) {
  const cle = a.interventionId;
  if (carteUI.trajets[cle]) return;
  carteUI.trajets[cle] = { groupe: null };
  const map = carteUI.carte;
  let t;
  try { t = await api(`/api/portail/interventions-ambulance/${cle}/itineraire`); } catch (e) { delete carteUI.trajets[cle]; return; }
  if (carteUI.carte !== map || !carteUI.trajets[cle]) return;
  carteUI.trajets[cle] = {
    ambulanceId: a.ambulanceId,
    couches: {
      EN_ROUTE: L.polyline(t.versPatient.points, { color: PHASES_UI.EN_ROUTE[1], weight: 5, opacity: 0.75 }),
      TRANSPORT: L.polyline(t.versHopital.points, { color: PHASES_UI.TRANSPORT[1], weight: 5, opacity: 0.75 }),
      RETOUR: L.polyline(t.retourBase.points, { color: PHASES_UI.RETOUR[1], weight: 4, opacity: 0.6, dashArray: '6 8' }),
    },
  };
  majTrajets(cle, carteUI.phases[a.ambulanceId] || a.phase);
}
function majTrajets(cle, phase) {
  const t = carteUI.trajets[cle]; if (!t || !t.couches) return;
  // Trajets encore utiles : l'étape en cours, plus le futur transport vers l'hôpital
  const visibles = { EN_ROUTE: ['EN_ROUTE', 'TRANSPORT'], SUR_PLACE: ['TRANSPORT'], TRANSPORT: ['TRANSPORT'], RETOUR: ['RETOUR'] }[phase] || [];
  Object.entries(t.couches).forEach(([p, c]) => {
    if (!visibles.includes(p)) return c.remove();
    c.setStyle({ opacity: p === phase ? 0.8 : 0.3 });
    c.addTo(carteUI.carte);
  });
}
function recevoirPositions(liste) {
  const map = carteUI.carte; if (!map) return;
  const t0 = performance.now();
  const enCharge = new Set();
  for (const a of liste) {
    const [, couleur] = PHASES_UI[a.phase];
    let v = carteUI.vehicules[a.ambulanceId];
    if (!v) {
      v = carteUI.vehicules[a.ambulanceId] = { marqueur: L.marker(a.position, { icon: icone('ambulance', SVG_AMBULANCE, 38), zIndexOffset: 1000 }).addTo(map).bindTooltip('', { direction: 'top', offset: [0, -16] }), vers: a.position };
    }
    const actuel = v.marqueur.getLatLng();
    Object.assign(v, { de: [actuel.lat, actuel.lng], vers: a.position, t0 });
    const el = v.marqueur.getElement().firstElementChild;
    el.style.color = couleur; el.style.borderColor = couleur;
    el.classList.toggle('urgence', a.phase === 'EN_ROUTE' || a.phase === 'TRANSPORT');
    v.marqueur.setTooltipContent(`<b>${esc(a.ambulanceId)}</b> ${esc(PHASES_UI[a.phase][0])}`);
    if (carteUI.phases[a.ambulanceId] !== undefined && carteUI.phases[a.ambulanceId] === 'A_LA_BASE' && a.phase === 'EN_ROUTE') {
      // nouvelle mission : cadrer véhicule, domicile et hôpital
      carteUI.suivi = null;
      map.fitBounds([a.position, carteUI.ref.patients[a.patientId].position, carteUI.ref.hopitaux[a.hopitalId].position], { padding: [60, 60], maxZoom: 15 });
    }
    carteUI.phases[a.ambulanceId] = a.phase;
    if (a.interventionId) { tracerItineraire(a); majTrajets(a.interventionId, a.phase); }
    if (a.phase === 'EN_ROUTE' || a.phase === 'SUR_PLACE') enCharge.add(a.patientId);
  }
  const actives = new Set(liste.map((a) => a.interventionId));
  Object.keys(carteUI.trajets).filter((k) => !actives.has(k)).forEach((k) => {
    Object.values(carteUI.trajets[k].couches || {}).forEach((c) => c.remove()); delete carteUI.trajets[k];
  });
  Object.entries(carteUI.domiciles).forEach(([id, m]) => m.getElement().firstElementChild.classList.toggle('alerte', enCharge.has(id)));
  const missions = liste.filter((a) => a.phase !== 'A_LA_BASE').length;
  const info = $('#carte-info'); if (!info) return;
  info.textContent = `● en direct · ${heure(Date.now())} · ${missions} mission(s) · GPS simulé, temps accéléré`;
  $('#flotte').innerHTML = liste.map((a) => {
    const [texte, couleur] = PHASES_UI[a.phase];
    const dest = a.phase === 'EN_ROUTE' || a.phase === 'SUR_PLACE' ? nomPatient(a.patientId) : a.phase === 'TRANSPORT' ? carteUI.ref.hopitaux[a.hopitalId].nom : a.base;
    return `<div class="vehicule ${carteUI.suivi === a.ambulanceId ? 'suivi' : ''}" data-amb="${esc(a.ambulanceId)}" title="Cliquer pour suivre" style="border-left-color:${couleur}">
      <div class="carte-entete" style="margin:0"><b>${esc(a.ambulanceId)}</b><span style="color:${couleur};font-weight:600;font-size:12px">${esc(texte)}</span></div>
      <div class="muted" style="font-size:12px">${esc(a.type)} · ${esc(a.immatriculation)}<br>${a.phase === 'A_LA_BASE' ? 'Base : ' : '→ '}${esc(dest)}</div>
      ${a.distanceRestanteM ? `<div class="avance"><i style="width:${Math.round(a.avancement * 100)}%;background:${couleur}"></i></div><div class="muted" style="font-size:12px">${(a.distanceRestanteM / 1000).toFixed(1)} km · ≈ ${a.minutesRestantes} min en conditions réelles</div>` : ''}
    </div>`;
  }).join('');
}
