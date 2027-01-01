// Suivi 2027 : logique du plan (fonctions pures, testées avec Node) puis interface.
'use strict';

// ---------- Plan ----------
const DEPART = '2027-01-01';
// Poids visé à la fin de chaque mois (scénario ambitieux du plan).
const JALONS = [
  ['2027-01-01', 88], ['2027-01-31', 86], ['2027-02-28', 84], ['2027-03-31', 82],
  ['2027-04-30', 81], ['2027-05-31', 79], ['2027-06-30', 77], ['2027-07-31', 75],
  ['2027-08-31', 74], ['2027-09-30', 72], ['2027-10-31', 70], ['2027-11-30', 69],
  ['2027-12-31', 68],
];
const ZONE = { bas: 68, haut: 72 };
const SEMAINE_1 = '2027-01-04'; // lundi de la première semaine d'entraînement
const JOURS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

const jour = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
const iso = (n) => new Date(n * 86400000).toISOString().slice(0, 10);

// Poids prévu par le plan à une date, par interpolation entre deux jalons.
function poidsPlan(date) {
  const d = jour(date);
  if (d <= jour(JALONS[0][0])) return JALONS[0][1];
  for (let i = 1; i < JALONS.length; i++) {
    const a = jour(JALONS[i - 1][0]), b = jour(JALONS[i][0]);
    if (d <= b) return JALONS[i - 1][1] + (JALONS[i][1] - JALONS[i - 1][1]) * (d - a) / (b - a);
  }
  return JALONS[JALONS.length - 1][1];
}

// Numéro de semaine d'entraînement (1 = semaine du lundi 4 janvier), 0 avant.
function semaine(date) {
  const n = Math.floor((jour(date) - jour(SEMAINE_1)) / 7) + 1;
  return n < 1 ? 0 : n;
}

// Séance prévue un jour donné, ou null pour un jour de repos.
function seancePrevue(date) {
  const s = semaine(date);
  const j = new Date(jour(date) * 86400000).getUTCDay();
  if (s === 0) return null;
  if (s > 13) return { titre: 'Phase suivante', detail: 'À détailler avec Claude après les tests de fin mars.', option: true };
  const series = s <= 2 ? '2 séries' : '3 séries';
  if (j === 2) return { titre: 'Force A', detail: `Squat, développé au sol avec haltères, rowing, gainage (${series} de 8 à 12). Puis 15 min de rameur facile.` };
  if (j === 5) return { titre: 'Force B', detail: `Soulevé de terre roumain, tirage vertical prise neutre, fentes, tirage visage, rotations externes (${series} de 8 à 12). Puis 15 min de vélo facile.` };
  if (j === 0) return { titre: 'Tapis en pente', detail: s <= 2 ? '30 min à 5 % de pente, en pouvant parler.' : '45 à 60 min, pente de 5 à 10 %, puis 10 min d’appuis et d’équilibre.' };
  if (j === 3 && s >= 3) {
    if (s <= 6) return { titre: 'Rameur doux', detail: '30 min à allure régulière, en pouvant parler.' };
    if (s <= 8) return { titre: 'HIIT', detail: 'Vélo ou rameur : 8 min faciles, 6 fois 1 min soutenue et 1 min 30 facile, 7 min faciles.' };
    return { titre: 'HIIT sprint', detail: 'Vélo ou rameur : 8 min faciles, 8 fois 20 s de sprint et 1 min 40 facile, 6 min faciles.' };
  }
  if (j === 6 && s >= 5) return { titre: 'RPM', detail: 'Environ 45 min, résistance modérée. Après l’avis du médecin.' };
  if (j === 1 && s >= 9) return { titre: 'Rameur doux', detail: '30 min faciles, seulement si tu récupères bien.', option: true };
  return null;
}

// Moyenne des pesées sur les 7 jours qui se terminent à la date donnée.
function moyenne7(pesees, date) {
  const fin = jour(date);
  const v = Object.keys(pesees).filter((k) => jour(k) > fin - 7 && jour(k) <= fin).map((k) => pesees[k]);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

// Rythme en kg par semaine sur les 21 derniers jours (positif = perte), ou null.
function rythme(pesees, date) {
  const a = moyenne7(pesees, iso(jour(date) - 21)), b = moyenne7(pesees, date);
  return a === null || b === null ? null : (a - b) / 3;
}

function conseil(r, date) {
  if (r === null) return 'Continue les pesées : le rythme se calcule après trois semaines.';
  const mois = +date.slice(5, 7);
  const doux = [4, 8, 11, 12].includes(mois);
  if (r > 0.9) return 'Tu perds trop vite : ajoute 200 kcal par jour.';
  if (r < 0.3 && !doux) return 'Perte trop lente : 150 kcal de moins par jour, ou 2 000 pas de plus.';
  return 'Rythme dans la cible : ne change rien.';
}

if (typeof module !== 'undefined') module.exports = { poidsPlan, semaine, seancePrevue, moyenne7, rythme, conseil, jour, iso };

// ---------- Interface ----------
if (typeof document !== 'undefined') (function () {
  const CLE = 'suivi2027';
  const $ = (id) => document.getElementById(id);
  const fr = (n, d = 1) => n.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
  const auj = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

  let etat = { pesees: {}, seances: {}, mesures: {}, maj: null };
  let sync = { proprietaire: '', depot: '', jeton: '' };
  try { etat = Object.assign(etat, JSON.parse(localStorage.getItem(CLE) || '{}')); } catch (e) { /* données illisibles : on repart à vide */ }
  try { sync = Object.assign(sync, JSON.parse(localStorage.getItem(CLE + ':sync') || '{}')); } catch (e) { /* idem */ }

  function enregistrer() {
    etat.maj = new Date().toISOString();
    try { localStorage.setItem(CLE, JSON.stringify(etat)); } catch (e) { message('L’enregistrement sur le téléphone a échoué.', true); return; }
    afficher();
    if (sync.jeton) envoyer(true);
  }

  function message(texte, erreur) {
    const m = $('message');
    m.textContent = texte;
    m.className = erreur ? 'message erreur' : 'message';
    m.hidden = false;
    clearTimeout(message.t);
    message.t = setTimeout(() => { m.hidden = true; }, 5000);
  }

  // ----- Onglets -----
  function onglet(nom) {
    for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== 'vue-' + nom;
    for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-current', b.dataset.vue === nom ? 'page' : 'false');
  }
  for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => onglet(b.dataset.vue));

  // ----- Affichage -----
  function afficher() {
    const d = auj();
    const m = moyenne7(etat.pesees, d), plan = poidsPlan(d);
    $('moyenne').textContent = m === null ? '–' : fr(m) + ' kg';
    $('plan').textContent = fr(plan) + ' kg';
    const ecart = $('ecart');
    if (m === null) { ecart.textContent = 'Saisis ta première pesée'; ecart.className = 'pastille'; }
    else {
      const e = m - plan;
      ecart.textContent = Math.abs(e) < 0.5 ? 'Sur la courbe' : e > 0 ? `${fr(e)} kg au-dessus du plan` : `${fr(-e)} kg d’avance`;
      ecart.className = 'pastille ' + (e > 1.5 ? 'retard' : 'bien');
    }
    const r = rythme(etat.pesees, d);
    $('rythme').textContent = r === null ? '' : `Rythme sur 3 semaines : ${fr(r, 2)} kg par semaine. `;
    $('conseil').textContent = conseil(r, d);

    const s = seancePrevue(d), sem = semaine(d);
    $('jour').textContent = JOURS[new Date().getDay()] + (sem ? `, semaine ${sem}` : '');
    $('seance-titre').textContent = s ? s.titre + (s.option ? ' (en option)' : '') : sem ? 'Repos' : 'Le plan commence mardi 5 janvier';
    $('seance-detail').textContent = s ? s.detail : sem ? '10 min de mobilité si tu veux : hanches, chevilles, épaules.' : 'D’ici là : pèse-toi et prends rendez-vous pour ton bilan médical.';
    const fait = !!etat.seances[d];
    $('seance-faite').textContent = fait ? 'Séance faite ✓ (annuler)' : 'Marquer la séance comme faite';
    $('seance-faite').className = fait ? 'secondaire' : '';
    $('seance-faite').hidden = !s;

    // Semaine en cours : séances faites sur séances prévues.
    const lundi = jour(d) - ((new Date(jour(d) * 86400000).getUTCDay() + 6) % 7);
    let prevues = 0, faites = 0;
    for (let i = 0; i < 7; i++) {
      const k = iso(lundi + i), p = seancePrevue(k);
      if (p && !p.option) prevues++;
      if (etat.seances[k]) faites++;
    }
    $('bilan-semaine').textContent = sem ? `Cette semaine : ${faites} séance${faites > 1 ? 's' : ''} faite${faites > 1 ? 's' : ''} sur ${prevues} prévue${prevues > 1 ? 's' : ''}.` : '';

    if (etat.pesees[d] !== undefined && document.activeElement !== $('poids')) $('poids').value = String(etat.pesees[d]).replace('.', ',');
    courbe();
    historique();
    $('etat-sync').textContent = sync.jeton ? `Relié à ${sync.proprietaire}/${sync.depot}.` : 'Pas encore relié : tes données restent sur ce téléphone.';
  }

  function courbe() {
    const L = 340, H = 240, g = 34, dr = 10, ht = 12, bs = 24;
    const d0 = jour(DEPART), d1 = jour('2027-12-31');
    const x = (d) => g + (d - d0) / (d1 - d0) * (L - g - dr);
    const y = (kg) => ht + (90 - kg) / (90 - 66) * (H - ht - bs);
    const svg = $('courbe');
    const ns = 'http://www.w3.org/2000/svg';
    svg.textContent = '';
    const el = (nom, attrs, texte) => {
      const e = document.createElementNS(ns, nom);
      for (const k in attrs) e.setAttribute(k, attrs[k]);
      if (texte !== undefined) e.textContent = texte;
      svg.appendChild(e);
      return e;
    };
    el('rect', { x: g, y: y(ZONE.haut), width: L - g - dr, height: y(ZONE.bas) - y(ZONE.haut), class: 'zone' });
    for (const kg of [70, 75, 80, 85, 90]) {
      el('line', { x1: g, x2: L - dr, y1: y(kg), y2: y(kg), class: 'grille' });
      el('text', { x: g - 6, y: y(kg) + 4, 'text-anchor': 'end', class: 'axe' }, String(kg));
    }
    ['janv.', 'avr.', 'juil.', 'oct.'].forEach((nom, i) => el('text', { x: x(jour(`2027-${String(i * 3 + 1).padStart(2, '0')}-01`)), y: H - 6, class: 'axe' }, nom));
    el('polyline', { points: JALONS.map(([d, kg]) => `${x(jour(d)).toFixed(1)},${y(kg).toFixed(1)}`).join(' '), class: 'trait-plan' });
    const dates = Object.keys(etat.pesees).sort();
    for (const d of dates) el('circle', { cx: x(jour(d)), cy: y(etat.pesees[d]), r: 2, class: 'pesee' });
    if (dates.length) {
      el('polyline', { points: dates.map((d) => `${x(jour(d)).toFixed(1)},${y(moyenne7(etat.pesees, d)).toFixed(1)}`).join(' '), class: 'trait-moyenne' });
      const der = dates[dates.length - 1];
      el('circle', { cx: x(jour(der)), cy: y(moyenne7(etat.pesees, der)), r: 4.5, class: 'dernier' });
    }
  }

  function historique() {
    const liste = $('historique');
    liste.textContent = '';
    const dates = [...new Set([...Object.keys(etat.pesees), ...Object.keys(etat.mesures)])].sort().reverse().slice(0, 30);
    if (!dates.length) { const li = document.createElement('li'); li.textContent = 'Aucune donnée pour l’instant.'; liste.appendChild(li); return; }
    for (const d of dates) {
      const li = document.createElement('li');
      const m = etat.mesures[d] || {};
      const parts = [];
      if (etat.pesees[d] !== undefined) parts.push(fr(etat.pesees[d]) + ' kg');
      if (m.taille) parts.push('taille ' + fr(m.taille) + ' cm');
      if (m.grasse) parts.push('masse grasse ' + fr(m.grasse) + ' %');
      const date = document.createElement('span');
      date.textContent = new Date(jour(d) * 86400000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
      const val = document.createElement('span');
      val.textContent = parts.join(' · ');
      li.append(date, val);
      liste.appendChild(li);
    }
  }

  // ----- Saisie -----
  const nombre = (id, min, max) => {
    const v = parseFloat($(id).value.replace(',', '.'));
    return Number.isFinite(v) && v >= min && v <= max ? Math.round(v * 10) / 10 : null;
  };
  $('form-poids').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = nombre('poids', 40, 200);
    if (v === null) { message('Saisis un poids entre 40 et 200 kg.', true); return; }
    etat.pesees[auj()] = v;
    enregistrer();
    message('Pesée enregistrée.');
  });
  $('seance-faite').addEventListener('click', () => {
    const d = auj();
    if (etat.seances[d]) delete etat.seances[d];
    else etat.seances[d] = (seancePrevue(d) || { titre: 'Séance' }).titre;
    enregistrer();
  });
  $('form-mesures').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = nombre('taille', 50, 200), gr = nombre('grasse', 3, 70);
    if (t === null && gr === null) { message('Saisis un tour de taille ou une masse grasse.', true); return; }
    const m = Object.assign({}, etat.mesures[auj()]);
    if (t !== null) m.taille = t;
    if (gr !== null) m.grasse = gr;
    etat.mesures[auj()] = m;
    $('form-mesures').reset();
    enregistrer();
    message('Mesure enregistrée.');
  });

  // ----- Lien avec GitHub : le fichier data/suivi.json est celui que Claude lit -----
  const api = () => `https://api.github.com/repos/${encodeURIComponent(sync.proprietaire)}/${encodeURIComponent(sync.depot)}/contents/data/suivi.json`;
  const entetes = () => ({ Authorization: 'Bearer ' + sync.jeton, Accept: 'application/vnd.github+json' });
  const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  const deb64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
  let enCours = false, aRefaire = false;

  async function distant() {
    const r = await fetch(api(), { headers: entetes(), cache: 'no-store' });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('GitHub a répondu ' + r.status);
    const j = await r.json();
    return { sha: j.sha, donnees: JSON.parse(deb64(j.content)) };
  }
  async function envoyer(silencieux) {
    if (enCours) { aRefaire = true; return; }
    enCours = true;
    try {
      const d = await distant();
      const corps = { message: 'Suivi : ' + auj(), content: b64(JSON.stringify(etat, null, 1)) };
      if (d) corps.sha = d.sha;
      const r = await fetch(api(), { method: 'PUT', headers: entetes(), body: JSON.stringify(corps) });
      if (!r.ok) throw new Error('GitHub a répondu ' + r.status);
      if (!silencieux) message('Données envoyées.');
    } catch (e) {
      message('Envoi impossible pour l’instant (' + e.message + '). Tes données restent sur ce téléphone.', true);
    }
    enCours = false;
    if (aRefaire) { aRefaire = false; envoyer(true); }
  }
  $('form-sync').addEventListener('submit', async (e) => {
    e.preventDefault();
    sync = { proprietaire: $('proprietaire').value.trim(), depot: $('depot').value.trim(), jeton: $('jeton').value.trim() };
    if (!sync.proprietaire || !sync.depot || !sync.jeton) { message('Remplis les trois champs.', true); return; }
    try {
      const d = await distant();
      localStorage.setItem(CLE + ':sync', JSON.stringify(sync));
      const vide = !Object.keys(etat.pesees).length && !Object.keys(etat.seances).length && !Object.keys(etat.mesures).length;
      if (d && vide) { etat = Object.assign(etat, d.donnees); localStorage.setItem(CLE, JSON.stringify(etat)); message('Relié. Tes données ont été récupérées.'); }
      else { await envoyer(true); message('Relié. Tes données sont envoyées.'); }
      $('jeton').value = '';
      afficher();
    } catch (err) {
      sync.jeton = '';
      message('Connexion refusée (' + err.message + '). Vérifie le dépôt et le jeton.', true);
    }
  });
  $('envoyer').addEventListener('click', () => (sync.jeton ? envoyer(false) : message('Relie d’abord l’app dans les réglages ci-dessous.', true)));
  $('copier').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(etat)); message('Données copiées.'); }
    catch (e) { message('La copie a été refusée par le téléphone.', true); }
  });

  $('proprietaire').value = sync.proprietaire;
  $('depot').value = sync.depot;
  onglet('jour');
  afficher();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
