// Moteur général de suivi sportif. Tout ce qui est propre à une personne (objectifs, programme,
// exercices, tests) vient du plan, un fichier de données importable. Le code ne contient aucun plan.
'use strict';

// ---------- Fonctions pures (testées avec Node) ----------
const jour = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
const iso = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
const jourSemaine = (date) => new Date(jour(date) * 86400000).getUTCDay();

// Valeur prévue à une date, par interpolation entre deux jalons [date, valeur].
function interpole(jalons, date) {
  const d = jour(date);
  if (d <= jour(jalons[0][0])) return jalons[0][1];
  for (let i = 1; i < jalons.length; i++) {
    const a = jour(jalons[i - 1][0]), b = jour(jalons[i][0]);
    if (d <= b) return jalons[i - 1][1] + (jalons[i][1] - jalons[i - 1][1]) * (d - a) / (b - a);
  }
  return jalons[jalons.length - 1][1];
}

// Numéro de semaine du programme (1 = semaine de plan.debut), 0 avant le début.
function semaineDe(plan, date) {
  const n = Math.floor((jour(date) - jour(plan.debut)) / 7) + 1;
  return n < 1 ? 0 : n;
}

// Ce que le programme prévoit un jour donné :
// {avant:true} | {fin:true} | null (repos) | {id, seance, option}
function prevu(plan, date) {
  const s = semaineDe(plan, date);
  if (s === 0) return { avant: true };
  const bloc = (plan.programme || []).find((b) => s >= b.semaines[0] && s <= b.semaines[1]);
  if (!bloc) return { fin: true };
  const v = bloc.jours[String(jourSemaine(date))];
  if (!v) return null;
  const id = typeof v === 'string' ? v : v.seance;
  const seance = plan.seances[id];
  return seance ? { id, seance, option: typeof v === 'object' && !!v.option } : null;
}

// Le même plan, commencé plus tard : sert à répéter un palier ou à reprendre après un arrêt.
function decaler(plan, semaines) { return semaines ? Object.assign({}, plan, { debut: iso(jour(plan.debut) + 7 * semaines) }) : plan; }
// Séances faites entre deux dates ; une routine ne compte que si le plan le dit (compte).
function seancesFaites(plan, journal, du, au) {
  return journal.filter((e) => e.date >= du && e.date <= au && (e.type !== 'routine' || (plan.seances[e.seance] || {}).compte)).length;
}

// Moyenne (null sous min valeurs) des valeurs {date: nombre} sur les 7 jours qui se terminent à la date donnée.
function moyenne7(valeurs, date, min) {
  const fin = jour(date);
  const v = Object.keys(valeurs || {}).filter((k) => jour(k) > fin - 7 && jour(k) <= fin).map((k) => valeurs[k]);
  return v.length >= (min || 1) ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

// Variation par semaine sur 21 jours, dans le sens de l'objectif (positif = on avance), ou null.
function rythme(valeurs, date, jalons, min) {
  const a = moyenne7(valeurs, iso(jour(date) - 21), min), b = moyenne7(valeurs, date, min);
  if (a === null || b === null) return null;
  const baisse = jalons[jalons.length - 1][1] < jalons[0][1];
  return (baisse ? a - b : b - a) / 3;
}

// Où en est le rythme : 'attente' | 'rapide' | 'lent' | 'bon'.
function etatRythme(objectif, r, date) {
  const regle = objectif.rythme || {};
  if (r === null) return 'attente';
  if (regle.max !== undefined && r > regle.max) return 'rapide';
  if (regle.min !== undefined && r < regle.min && !(regle.mois_sans_minimum || []).includes(+date.slice(5, 7))) return 'lent';
  return 'bon';
}

function conseil(objectif, r, date) {
  const regle = objectif.rythme;
  if (!regle) return '';
  const e = etatRythme(objectif, r, date);
  if (e === 'attente') return 'Le rythme se calcule après trois semaines de mesures' + (regle.mesures_min ? `, avec au moins ${regle.mesures_min} mesures par semaine.` : '.');
  if (e === 'rapide') return regle.trop_rapide || 'Rythme plus rapide que prévu.';
  if (e === 'lent') return regle.trop_lent || 'Rythme plus lent que prévu.';
  return regle.bon || 'Rythme dans la cible.';
}

// Dernière fois qu'un exercice a été fait avant une date : {date, series:[{kg, reps}]} ou null.
function dernierePerf(journal, exId, avant) {
  for (let i = journal.length - 1; i >= 0; i--) {
    const e = journal[i];
    if (avant && e.date >= avant) continue;
    const series = (e.series || []).filter((s) => s.ex === exId);
    if (series.length) return { date: e.date, series };
  }
  return null;
}

// Fourchette de répétitions lue dans un texte comme « 8 à 12 » : [8, 12], ou null.
function fourchette(reps) {
  const m = /^(\d+)\s*(?:à|-)\s*(\d+)$/.exec(String(reps).trim());
  return m ? [+m[1], +m[2]] : null;
}

// Charge conseillée d'après la dernière séance (double progression) : {kg, raison} ou null.
// On monte les répétitions dans la fourchette, puis la charge ; des répétitions ratées ne font jamais monter.
function chargeConseillee(prevision, avant, pas) {
  const f = fourchette(prevision.reps);
  const series = avant ? avant.series.filter((q) => q.kg > 0) : [];
  if (!f || !series.length) return null;
  const kg = Math.max(...series.map((q) => q.kg)), p = pas || 1;
  if (series.some((q) => q.reps < f[0])) return { kg, raison: `Moins de ${f[0]} répétitions sur une série la dernière fois : garde la même charge.` };
  if (series.length >= prevision.series && series.every((q) => q.kg === kg && q.reps >= f[1])) {
    const hausse = Math.max(p, Math.round(kg * 0.025 / p) * p);
    return { kg: Math.round((kg + hausse) * 100) / 100, raison: `${f[1]} répétitions partout la dernière fois : ajoute ${String(hausse).replace('.', ',')} kg.` };
  }
  return { kg, raison: `Même charge que la dernière fois : vise ${f[1]} répétitions à chaque série.` };
}

// Pas des boutons − et + pour une charge : 1 kg jusqu'à 20 kg, 2,5 kg au-delà.
const pasCharge = (kg, sens) => (kg < 20 || (kg === 20 && sens < 0) ? 1 : 2.5);
// Durée en secondes lue dans une dose comme « 2 × 30 s par jambe » ou « 2 × 1 min », sinon 0.
function secondesDe(dose) {
  const m = /(?:^|×\s*)(\d+)\s*(s|min)(?![a-z])/.exec(String(dose || ''));
  return m ? +m[1] * (m[2] === 'min' ? 60 : 1) : 0;
}
// Trois à cinq graduations rondes qui encadrent deux valeurs.
function graduations(min, max) {
  const ecart = Math.max(max - min, 1), brut = ecart / 3, p = 10 ** Math.floor(Math.log10(brut));
  const pas = [1, 2, 5, 10].map((k) => k * p).find((k) => k >= brut), r = [];
  for (let k = Math.floor(min / pas); ; k++) { r.push(Math.round(k * pas * 100) / 100); if (k * pas >= max && r.length > 1) return r; }
}

// Force maximale estimée sur une répétition (formule d'Epley), fiable jusqu'à 15 répétitions environ.
const unRM = (kg, reps) => (kg > 0 && reps > 0 && reps <= 15 ? kg * (1 + reps / 30) : 0);
// Meilleure force maximale estimée de chaque jour pour un exercice : {date: kg}.
function forceParDate(journal, exId) {
  const r = {};
  for (const e of journal) for (const q of e.series || []) {
    if (q.ex !== exId) continue;
    const v = Math.round(unRM(q.kg, q.reps) * 10) / 10;
    if (v > (r[e.date] || 0)) r[e.date] = v;
  }
  return r;
}
// Record de force maximale estimée pour un exercice : {date, kg} ou null.
function record(journal, exId) {
  const f = forceParDate(journal, exId);
  let meilleur = null;
  for (const d of Object.keys(f).sort()) if (!meilleur || f[d] > meilleur.kg) meilleur = { date: d, kg: f[d] };
  return meilleur;
}

// Séance d'un jour en tenant compte des reports {jour d'origine: jour d'arrivée}.
// Comme prevu(), avec en plus {reporteAu} pour un jour vidé et reportDe sur une séance déplacée.
function effectif(plan, reports, date) {
  const r = reports || {};
  const origine = Object.keys(r).find((k) => r[k] === date);
  if (origine) { const q = prevu(plan, origine); if (q && q.id) return Object.assign({}, q, { option: false, reportDe: origine }); }
  const p = prevu(plan, date);
  if (p && p.id && r[date]) return { reporteAu: r[date] };
  return p;
}
// Premier jour de repos, ou sans autre séance qu'une option, dans les six jours suivants ; sinon null.
function prochainJourLibre(plan, reports, date) {
  for (let i = 1; i <= 6; i++) { const d = iso(jour(date) + i); const q = effectif(plan, reports, d); if (q === null || q.option) return d; }
  return null;
}

// Avancement d'une figure {etapes: [...]} d'après le nombre d'étapes déjà validées.
function etatFigure(figure, faites) {
  const total = figure.etapes.length, n = Math.min(Math.max(faites || 0, 0), total);
  return { faites: n, total, courante: n < total ? figure.etapes[n] : null };
}

// ----- Repas décrits en texte libre -----
// Le chiffrage se fait hors de l'app : elle prépare la demande, puis relit la réponse collée.
function messageRepas(r) {
  return `Cap 68, repas ${r.id}\n« ${r.texte} »\n\nEstime chaque aliment de ce repas. Réponds par une seule ligne JSON, sans autre texte, sous cette forme :\n{"cap68":"repas","id":"${r.id}","lignes":[{"nom":"aliment","quantite":"120 g","kcal":300,"proteines":12}]}`;
}
// Renvoie { id, lignes } ou { erreur }.
function lireRepas(texte) {
  const t = String(texte || ''), brut = t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1);
  let o = null;
  for (const essai of [brut, brut.replace(/[“”«»]/g, '"')]) { try { o = JSON.parse(essai); break; } catch (e) { /* on essaie la suite */ } }
  if (!o || o.cap68 !== 'repas' || !Array.isArray(o.lignes) || !o.lignes.length) return { erreur: 'Réponse illisible. Colle la ligne entière, de { à }.' };
  const lignes = [];
  for (const l of o.lignes.slice(0, 40)) {
    const kcal = Number(l && l.kcal), prot = Number(l && l.proteines);
    if (!l || typeof l.nom !== 'string' || !l.nom.trim() || !(kcal >= 0 && kcal <= 5000)) return { erreur: 'Une ligne de la réponse est incomplète.' };
    lignes.push({ nom: l.nom.trim().slice(0, 80), quantite: String(l.quantite || '').slice(0, 40), kcal: Math.round(kcal), proteines: prot >= 0 && prot <= 500 ? Math.round(prot) : 0 });
  }
  return { id: String(o.id || ''), lignes };
}
// Total d'une journée ; attente = repas pas encore chiffrés.
function totalRepas(repas, date) {
  const t = { kcal: 0, proteines: 0, repas: 0, attente: 0 };
  for (const r of repas) {
    if (r.date !== date) continue;
    t.repas++;
    if (!r.lignes) { t.attente++; continue; }
    for (const l of r.lignes) { t.kcal += l.kcal || 0; t.proteines += l.proteines || 0; }
  }
  return t;
}

// Recherche dans une bibliothèque d'exercices [{nom, alias, muscles}] : tous les mots doivent se trouver
// dans le nom ou un autre nom, sans tenir compte des accents ni des majuscules. Filtre optionnel par muscle.
const sansAccent = (t) => String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function chercher(biblio, texte, muscle, max) {
  const mots = sansAccent(texte || '').split(/\s+/).filter(Boolean), trouves = [];
  for (const e of biblio) {
    if (muscle && !(e.muscles || []).includes(muscle)) continue;
    const ou = sansAccent([e.nom].concat(e.alias || []).join(' '));
    if (mots.every((m) => ou.includes(m))) trouves.push(e);
    if (trouves.length >= (max || 40)) break;
  }
  return trouves;
}

// Vérifie un plan avant de l'accepter. Renvoie la liste des problèmes (vide si le plan est utilisable).
function validerPlan(p) {
  const err = [];
  if (!p || typeof p !== 'object') return ['Le texte n’est pas un plan.'];
  if (!p.nom) err.push('Il manque le nom du plan.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.debut || '')) err.push('La date de début est absente ou mal écrite.');
  if (!Array.isArray(p.mesures) || !p.mesures.length) err.push('Il faut au moins une mesure.');
  if (!p.seances || typeof p.seances !== 'object') err.push('Il manque les séances.');
  if (!Array.isArray(p.programme)) err.push('Il manque le programme.');
  if (err.length) return err;
  const mesures = new Set(p.mesures.map((m) => m.id));
  const exos = new Set((p.exercices || []).map((e) => e.id));
  const activites = new Set((p.activites || []).map((a) => a.id));
  for (const e of p.exercices || []) for (const r of e.remplacements || []) if (!exos.has(r)) err.push(`Exercice ${e.id} : remplacement inconnu ${r}.`);
  for (const o of p.objectifs || []) {
    if (!mesures.has(o.mesure)) err.push(`Objectif sur une mesure inconnue : ${o.mesure}.`);
    if (!Array.isArray(o.jalons) || o.jalons.length < 2) err.push(`L’objectif ${o.mesure} a besoin d’au moins deux jalons.`);
  }
  for (const [id, s] of Object.entries(p.seances)) {
    if (s.type === 'musculation') for (const e of s.exercices || []) { if (!exos.has(e.id)) err.push(`Séance ${id} : exercice inconnu ${e.id}.`); }
    else if (s.type === 'activite') { if (!activites.has(s.activite)) err.push(`Séance ${id} : activité inconnue ${s.activite}.`); }
    else if (s.type === 'routine') { if (!Array.isArray(s.elements) || !s.elements.length) err.push(`Séance ${id} : il manque les éléments.`); }
    else err.push(`Séance ${id} : type inconnu.`);
  }
  const figures = new Set((p.figures || []).map((f) => f.id));
  for (const f of p.figures || []) if (!Array.isArray(f.etapes) || !f.etapes.length) err.push(`Figure ${f.id} : il manque les étapes.`);
  for (const id of p.figures_actives || []) if (!figures.has(id)) err.push(`Figure suivie inconnue : ${id}.`);
  if (p.nutrition && !(p.nutrition.kcal > 0)) err.push('Nutrition : il manque les calories visées.');
  for (const b of p.programme) {
    if (!Array.isArray(b.semaines) || b.semaines.length !== 2) { err.push('Un bloc du programme n’a pas ses semaines.'); continue; }
    for (const v of Object.values(b.jours || {})) {
      const id = typeof v === 'string' ? v : v.seance;
      if (!p.seances[id]) err.push(`Le programme cite une séance inconnue : ${id}.`);
    }
  }
  return err;
}

// Données vides, et reprise des données de la première version de l'app.
function etatVide() { return { v: 2, mesures: {}, journal: [], douleurs: [], tests: [], reports: {}, noms: {}, figures: {}, figuresActives: null, repas: [], enCours: null, decalage: 0, sauvegarde: null, maj: null }; }
function migrer(ancien) {
  if (ancien && ancien.v === 2) return Object.assign(etatVide(), ancien);
  const e = etatVide();
  if (!ancien) return e;
  if (ancien.pesees && Object.keys(ancien.pesees).length) e.mesures.poids = Object.assign({}, ancien.pesees);
  for (const [d, m] of Object.entries(ancien.mesures || {})) {
    if (m.taille) (e.mesures.taille = e.mesures.taille || {})[d] = m.taille;
    if (m.grasse) (e.mesures.grasse = e.mesures.grasse || {})[d] = m.grasse;
  }
  for (const [d, titre] of Object.entries(ancien.seances || {})) e.journal.push({ date: d, nom: String(titre), type: 'libre' });
  e.journal.sort((a, b) => (a.date < b.date ? -1 : 1));
  return e;
}

if (typeof module !== 'undefined') module.exports = { etatRythme, pasCharge, secondesDe, graduations, messageRepas, lireRepas, totalRepas, decaler, seancesFaites, jour, iso, interpole, semaineDe, prevu, moyenne7, rythme, conseil, dernierePerf, fourchette, chargeConseillee, unRM, forceParDate, record, effectif, prochainJourLibre, chercher, etatFigure, validerPlan, migrer, etatVide };

// ---------- Interface ----------
if (typeof document !== 'undefined') (async function () {
  const CLE = 'suivi2027', CLE_PLAN = 'suivi2027:plan', CLE_BIBLIO = 'suivi2027:biblio';
  const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
  const ZONES = ['Cou', 'Épaule gauche', 'Épaule droite', 'Coude', 'Poignet', 'Haut du dos', 'Bas du dos', 'Hanche', 'Genou gauche', 'Genou droit', 'Cheville', 'Pied', 'Autre'];
  const INSEC = '\u00a0';
  const $ = (id) => document.getElementById(id);
  const fr = (n, d = 1) => Number(n).toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: d });
  const unite = (n, u, d) => fr(n, d) + (u ? INSEC + u : '');
  const auj = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const dateFr = (d, options) => new Date(jour(d) * 86400000).toLocaleDateString('fr-FR', Object.assign({ timeZone: 'UTC' }, options)).replace(/(^| )1 (?=\D)/, '$11er ');
  const dateCourte = (d) => dateFr(d, { day: 'numeric', month: 'long' });
  const nomJour = (d) => dateFr(d, { weekday: 'long', day: 'numeric', month: 'long' });
  const ilYA = (d) => { const n = jour(auj()) - jour(d); return n <= 0 ? 'aujourd’hui' : n === 1 ? 'hier' : `il y a ${n} jours`; };
  const maj = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  const mini = (t) => t.charAt(0).toLowerCase() + t.slice(1);
  const point = (t) => (/[.!?]$/.test(t) ? t : t + '.');
  const pluriel = (n, mot) => `${fr(n, 0)} ${mot}${n > 1 ? 's' : ''}`;
  const texteNombre = (v) => (v === undefined || v === null || v === '' ? '' : String(v).replace('.', ','));
  const nombre = (texte, min, max) => { const v = parseFloat(String(texte).replace(',', '.')); return Number.isFinite(v) && v >= min && v <= max ? Math.round(v * 100) / 100 : null; };

  // ----- Briques du système de design -----
  // Petit constructeur d'éléments : tout passe par textContent, jamais par du HTML.
  function el(tag, props, ...enfants) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'text') e.textContent = v;
      else if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of enfants.flat()) if (c || c === 0) e.append(c);
    return e;
  }
  const NS = 'http://www.w3.org/2000/svg';
  // Seul usage de innerHTML : les dessins fixes de icones.js.
  function icone(nom) {
    const s = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ class: 'c-icone', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
    s.innerHTML = ICONES[nom];
    return s;
  }
  const bloc = (...enfants) => el('section', { class: 'c-bloc' }, ...enfants);
  const titre = (texte) => el('h2', { class: 'titre-bloc', text: texte });
  const corps = (texte) => el('p', { class: 'corps', text: texte });
  const note = (texte) => el('p', { class: 'note c-second', text: texte });
  const val = (texte) => el('span', { class: 'libelle', text: texte });
  const entre = (...enfants) => el('div', { class: 'c-entre' }, ...enfants);
  const mot = (ic, texte, couleur) => el('span', { class: `c-mot onglet c-${couleur}` }, icone(ic), el('span', { text: texte }));
  const pastille = (genre, ic, texte) => el('span', { class: `c-etat onglet ${genre}` }, icone(ic), el('span', { text: texte }));
  const bouton = (texte, genre, ic, action) => el('button', { type: 'button', class: `c-bouton bouton ${genre}`, onclick: action }, ic ? icone(ic) : null, el('span', { text: texte }));
  const lien = (texte, genre, ic, href, props) => el('a', Object.assign({ class: `c-bouton bouton ${genre}`, href }, props), ic ? icone(ic) : null, el('span', { text: texte }));
  // Action irréversible : le premier appui change le bouton au même endroit, le second agit.
  const danger = (texte, confirmation, action) => {
    const b = bouton(texte, 'danger', 'supprimer', () => {
      if (b.classList.contains('danger-sur')) { action(); return; }
      b.className = 'c-bouton bouton danger-sur'; b.lastChild.textContent = confirmation;
    });
    return b;
  };
  // Ligne de liste : avec une action, elle se touche en entier et porte une flèche bleue.
  function ligne(ic, nom, detail, action, droite, grand) {
    const dedans = [ic ? icone(ic) : null, el('span', { class: 'corps-ligne' }, el('span', { class: grand ? 'chiffre-saisie' : 'libelle', text: nom }), detail ? el('span', { class: 'note c-second', text: detail }) : null), droite];
    return action ? el('button', { type: 'button', class: 'c-ligne', onclick: action }, ...dedans, el('span', { class: 'c-lien' }, icone('ouvrir'))) : el('div', { class: 'c-ligne' }, ...dedans);
  }
  const liste = (...lignes) => el('ul', { class: 'c-liste' }, ...lignes.flat().filter(Boolean).map((l) => el('li', {}, l)));
  const cle = (valeur, u) => el('p', { class: 'chiffre-cle' }, valeur, u ? INSEC : '', u ? el('span', { class: 'libelle c-second', text: u }) : null);
  function progression(nom, droite, part, genre) {
    const pc = Math.round(Math.min(1, Math.max(0, part)) * 100), barre = el('span');
    barre.style.width = pc + '%';
    return el('div', { class: 'c-pile-serree' }, entre(val(nom), val(droite)),
      el('div', { class: `c-progression ${genre || ''}`, role: 'progressbar', 'aria-label': nom, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pc }, barre));
  }
  let numero = 0;
  // Nombre réglable au pouce ou au clavier. options : {pas: nombre ou fonction, effort, depart, change}
  function reglage(nom, valeur, options) {
    const o = options || {}, id = 'r' + (++numero);
    const input = el('input', { id, class: 'chiffre-saisie nombre', inputmode: 'decimal', autocomplete: 'off', value: texteNombre(valeur), onfocus: (e) => e.target.select(), oninput: () => { input.removeAttribute('aria-invalid'); if (o.change) o.change(input.value); } });
    const bouger = (sens) => {
      const v = nombre(input.value, 0, 1e6), pas = typeof o.pas === 'function' ? o.pas(v || 0, sens) : o.pas || 1;
      const n = v === null ? (o.depart === undefined || o.depart === null ? (sens > 0 ? pas : 0) : o.depart) : Math.max(0, Math.round((v + sens * pas) * 100) / 100);
      input.value = texteNombre(n); input.removeAttribute('aria-invalid');
      if (o.change) o.change(input.value);
    };
    const carre = (sens, ic, mots) => el('button', { type: 'button', class: 'c-carre', 'aria-label': `${nom} : ${mots}`, onclick: () => bouger(sens) }, icone(ic));
    const e = el('div', { class: 'c-champ' }, el('label', { class: 'libelle', for: id, text: nom }), el('div', { class: `c-reglage ${o.effort ? 'effort' : ''}` }, carre(-1, 'retirer', 'moins'), input, carre(1, 'ajouter', 'plus')));
    // Lit la valeur ; si elle ne convient pas, marque le champ et dit quoi faire.
    e.lire = (min, max, aide) => { const v = nombre(input.value, min, max); if (v === null) { input.setAttribute('aria-invalid', 'true'); message(aide, 'alerte'); } return v; };
    return e;
  }
  function saisieTexte(nom, exemple, valeur, change, lignes) {
    const id = 't' + (++numero), props = { id, class: 'corps', placeholder: exemple, autocomplete: 'off', value: valeur || '', oninput: (e) => { if (change) change(e.target.value); } };
    const input = el(lignes ? 'textarea' : 'input', props);
    const e = el('div', { class: 'c-champ' }, el('label', { class: 'libelle', for: id, text: nom }), input);
    e.saisie = input;
    return e;
  }
  function echelle(nom, valeur, change) {
    const e = el('div', { class: 'c-echelle', role: 'group', 'aria-label': nom });
    for (let n = 1; n <= 10; n++) e.append(el('button', { type: 'button', class: 'c-option bouton', 'aria-pressed': String(n === valeur), text: n, onclick: (ev) => {
      for (const b of e.children) b.setAttribute('aria-pressed', String(b === ev.currentTarget));
      change(n);
    } }));
    return e;
  }

  // ----- Données -----
  let etat = etatVide();
  try { etat = migrer(JSON.parse(localStorage.getItem(CLE) || 'null')); } catch (e) { /* données illisibles : on repart à vide */ }
  let plan = null;
  try { const p = JSON.parse(localStorage.getItem(CLE_PLAN) || 'null'); if (p && !validerPlan(p).length) plan = p; } catch (e) { /* plan illisible */ }
  // Prend le plan du site s'il n'y en a pas, ou si c'est une version plus récente du même plan.
  async function chargerPlan() {
    try {
      const p = await (await fetch('plan.json', { cache: 'no-store' })).json();
      if (validerPlan(p).length || (plan && !(p.nom === plan.nom && (p.version || 0) > (plan.version || 0)))) return false;
      plan = p; localStorage.setItem(CLE_PLAN, JSON.stringify(p));
      return true;
    } catch (e) { return false; /* hors connexion */ }
  }
  if (!plan) await chargerPlan();
  function enregistrer() {
    etat.maj = new Date().toISOString();
    try { localStorage.setItem(CLE, JSON.stringify(etat)); return true; } catch (e) { message('L’enregistrement sur le téléphone a échoué. Télécharge une sauvegarde dans Réglages.', 'alerte'); return false; }
  }
  // Fait une action, l'enregistre, puis propose de l'annuler au lieu de demander « es-tu sûr ? ».
  function agir(texte, action, suite) {
    const avant = JSON.stringify(etat);
    action();
    if (enregistrer()) message(texte, '', () => { etat = JSON.parse(avant); enregistrer(); avis = null; afficher(); });
    (suite || afficher)();
  }

  // ----- Messages : dans la barre du bas, jamais par-dessus le contenu -----
  let avis = null;
  function message(texte, genre, annuler) { avis = { texte, genre: genre || '', annuler, neuf: !genre }; dessinerAvis(); }
  function dessinerAvis() {
    const z = $('avis');
    z.textContent = '';
    if (avis) z.append(el('div', { class: `c-message ${avis.genre}` }, icone(avis.genre ? 'erreur' : 'fait'), el('p', { class: 'texte-message libelle', text: avis.texte }),
      avis.annuler ? el('button', { type: 'button', class: 'c-bouton discret bouton', text: 'Annuler', onclick: avis.annuler }) : null));
    z.hidden = !avis;
    $('barre').hidden = !avis && !$('actions').childNodes.length;
  }

  // ----- Navigation : une pile d'écrans, que le bouton retour du téléphone suit aussi -----
  let pile = [{ vue: 'jour', p: {}, haut: 0 }];
  const ici = () => pile[pile.length - 1];
  const retenir = () => { ici().haut = $('vue').scrollTop; };
  const ouvrir = () => { afficher(); $('vue').scrollTop = ici().haut; $('titre').focus({ preventScroll: true }); };
  const entree = (vue, p) => ({ vue, p: p || {}, haut: 0 });
  function aller(vue, p) { retenir(); pile.push(entree(vue, p)); history.pushState({ n: pile.length - 1 }, ''); ouvrir(); }
  function remplacer(vue, p) { pile[pile.length - 1] = entree(vue, p); ouvrir(); }
  function revenir(n) { const k = Math.min(n || 1, pile.length - 1); if (!k) { ouvrir(); return; } pile.length -= k; history.go(-k); ouvrir(); }
  function racine(vue) {
    const cible = vue === 'jour' ? [entree('jour')] : [entree('jour'), entree(vue)], ecart = cible.length - pile.length;
    pile = cible;
    if (ecart > 0) history.pushState({ n: 1 }, ''); else if (ecart < 0) history.go(ecart);
    ouvrir();
  }
  history.replaceState({ n: 0 }, '');
  addEventListener('popstate', (e) => {
    const n = (e.state && e.state.n) || 0;
    if (n > pile.length - 1) { history.go(pile.length - 1 - n); return; }
    if (n < pile.length - 1) { pile.length = n + 1; ouvrir(); }
  });
  const ONGLETS = [['jour', 'aujourdhui', 'Aujourd’hui'], ['exercices', 'exercices', 'Exercices'], ['progres', 'progres', 'Progrès'], ['reglages', 'reglages', 'Réglages']];
  for (const [vue, ic, nom] of ONGLETS) $('onglets').append(el('button', { type: 'button', class: 'c-onglet onglet', 'data-vue': vue, onclick: () => racine(vue) }, icone(ic), el('span', { text: nom })));
  const enSaisie = () => !!document.activeElement && document.activeElement.matches('input, textarea');
  const champSaisie = (e) => e.target.matches && e.target.matches('input, textarea');
  addEventListener('focusin', (e) => { if (champSaisie(e)) { clearTimeout(champSaisie.t); document.body.classList.add('saisie'); } });
  addEventListener('focusout', (e) => { if (champSaisie(e)) champSaisie.t = setTimeout(() => document.body.classList.remove('saisie'), 300); });

  // Un écran rend {titre, contenu, barre, seance}. seance : plein écran, sans onglets.
  function afficher() {
    if (avis && !avis.neuf) avis = null;
    if (avis) avis.neuf = false;
    const r = ici(), e = plan || ['reglages', 'plan', 'donnees'].includes(r.vue) ? ECRANS[r.vue](r.p) : { titre: document.title, contenu: [bloc(titre('Aucun plan chargé'), corps('Connecte-toi à Internet et rouvre l’app, ou colle un plan dans Réglages.'), bouton('Coller un plan', '', null, () => aller('plan')))] };
    const sousEcran = pile.length > 1 && !ONGLETS.some(([v]) => v === r.vue && pile.length === 2 && !r.p.pour);
    $('retour').hidden = !sousEcran;
    $('titre').textContent = e.titre;
    $('titre').className = sousEcran ? 'titre-bloc' : 'titre-ecran';
    const haut = $('vue').scrollTop;
    $('vue').replaceChildren(...e.contenu.flat().filter(Boolean));
    $('vue').scrollTop = haut;
    $('actions').replaceChildren(...(e.barre || []).filter(Boolean));
    $('onglets').hidden = !!e.seance;
    const actif = (pile[1] && ONGLETS.some(([v]) => v === pile[1].vue) ? pile[1] : pile[0]).vue;
    for (const b of $('onglets').children) { if (b.dataset.vue === actif) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
    // Un champ retiré de l'écran ne prévient pas toujours qu'il a perdu la main.
    if (!enSaisie()) document.body.classList.remove('saisie');
    dessinerAvis();
  }
  $('retour').append(icone('retour'));
  $('retour').addEventListener('click', () => revenir());

  // ----- Accès au plan -----
  const prog = () => decaler(plan, etat.decalage);
  const nomMesure = (id) => plan.mesures.find((m) => m.id === id) || { id, nom: id, unite: '' };
  const nomExo = (id) => (plan.exercices || []).find((e) => e.id === id) || { id, nom: etat.noms[id] || id };
  const objectifDe = (id) => (plan.objectifs || []).find((o) => o.mesure === id);
  const pasMesure = (m) => m.pas || { kg: 0.1, '%': 0.1, cm: 0.5, h: 0.5, m: 0.05, 'km/h': 0.1, min: 1 }[m.unite] || 1;
  const derniere = (id, avant) => { const v = etat.mesures[id] || {}, d = Object.keys(v).filter((k) => !avant || k < avant).sort().pop(); return d ? { date: d, v: v[d] } : null; };
  const perf = (q, secondes) => (q.kg ? `${unite(q.kg, 'kg', 2)} ×${INSEC}${q.reps}` : secondes ? `${q.reps}${INSEC}s` : pluriel(q.reps, 'répétition'));
  // Plusieurs séries : la charge n'est répétée que si elle change, « 42,5 kg × 12, 12, 10 ».
  const perfs = (series, secondes) => series.map((q, i) => (i && q.kg && q.kg === series[i - 1].kg ? String(q.reps) : perf(q, secondes))).join(', ');
  const enSecondes = (id) => Object.values(plan.seances).some((s) => (s.exercices || []).some((e) => e.id === id && /s$/.test(e.reps)));
  const resumeSeance = (s) => (s.type === 'musculation' ? `${pluriel(s.exercices.length, 'exercice')}, ${pluriel(s.exercices.reduce((t, e) => t + e.series, 0), 'série')}` : s.consigne || '');

  // ----- Aujourd'hui -----
  // Ce qui s'est passé ou se passera un jour donné.
  function infoJour(d) {
    const p = effectif(prog(), etat.reports, d), faits = etat.journal.filter((e) => e.date === d), t = auj();
    if (faits.length) return { p, faits, ic: 'fait', mot: 'Faite', couleur: 'reussi', nom: faits.map((e) => e.nom).join(', ') };
    if (p && p.reporteAu) return { p, faits, ic: 'repos', mot: 'Repos', couleur: 'second', nom: `Séance reportée à ${nomJour(p.reporteAu)}` };
    if (!p || !p.id) return { p, faits, ic: d === t ? 'encours' : 'repos', mot: d === t ? 'Aujourd’hui' : 'Repos', couleur: d === t ? 'texte' : 'second', nom: p && p.avant ? 'Avant le programme' : 'Repos' };
    const nom = p.seance.nom + (p.option ? ', en option' : '');
    if (d === t) return { p, faits, ic: 'encours', mot: 'Aujourd’hui', couleur: 'lien', nom };
    return d < t ? { p, faits, ic: 'retirer', mot: p.option ? 'Passée' : 'Non faite', couleur: 'second', nom } : { p, faits, ic: 'avenir', mot: 'Prévue', couleur: 'second', nom };
  }
  // Semaine affichée : celle du jour, ou la première du programme s'il n'a pas commencé.
  function semaine() {
    const d = auj(), ref = semaineDe(prog(), d) ? d : prog().debut, lundi = jour(ref) - ((jourSemaine(ref) + 6) % 7);
    const jours = [0, 1, 2, 3, 4, 5, 6].map((i) => iso(lundi + i));
    let prevues = 0;
    for (const k of jours) { const q = effectif(prog(), etat.reports, k); if (q && q.id && !q.option) prevues++; }
    return { jours, numero: semaineDe(prog(), ref), prevues, faites: seancesFaites(plan, etat.journal, jours[0], jours[6]) };
  }
  // Les exercices s'ouvrent sur un aperçu ; une activité ou une routine s'ouvre directement.
  const ouvrirSeance = (id) => aller(plan.seances[id].type === 'musculation' ? 'apercu' : 'faire', { id });
  function reprendre() {
    const c = etat.enCours, s = plan.seances[c.id];
    ouvrirSeance(c.id);
    if (s.type === 'musculation') { const k = emplacements(c, s).findIndex((e) => !serieFaite(c, e)); if (k >= 0) aller('serie', { k }); }
  }

  function ecranJour() {
    const d = auj(), sem = semaine(), info = infoJour(d), p = info.p, blocs = [], c = etat.enCours && plan.seances[etat.enCours.id] ? etat.enCours : null;
    const date = note(maj(nomJour(d)) + (p && p.avant ? '' : `, semaine ${semaineDe(prog(), d)}`));
    const enRepos = (nom, texte) => [date, el('div', { class: 'c-mot' }, icone('repos'), titre(nom)), texte ? corps(point(texte)) : null];
    if (c) blocs.push(bloc(date, pastille('encours', 'encours', 'Séance en cours'), titre(plan.seances[c.id].nom), c.date !== d ? corps(`Commencée ${ilYA(c.date)}.`) : null, bouton('Reprendre la séance', '', 'demarrer', reprendre)));
    else if (info.faits.length) blocs.push(bloc(date, pastille('reussi', 'fait', 'Séance faite'), titre(info.nom)));
    else if (p && p.avant) blocs.push(bloc(date, titre('Le programme commence bientôt'), corps(`Première semaine à partir du ${nomJour(prog().debut)}.`)));
    else if (p && p.fin) blocs.push(bloc(date, titre('Le programme est terminé'), corps('Demande la suite à Claude, puis colle le nouveau plan dans Réglages.')));
    else if (p && p.reporteAu) blocs.push(bloc(...enRepos('Repos', `Séance reportée à ${nomJour(p.reporteAu)}`), bouton('Annuler le report', 'second', 'annuler', () => agir('Report annulé', () => { delete etat.reports[d]; }))));
    else if (!p || p.option) blocs.push(bloc(...enRepos('Repos', plan.repos), p ? liste(ligne('etirement', p.seance.nom, 'En option', () => ouvrirSeance(p.id))) : null));
    else blocs.push(bloc(date, titre(p.seance.nom), corps(resumeSeance(p.seance)), p.reportDe ? note(`Reportée de ${nomJour(p.reportDe)}.`) : null, bouton('Commencer la séance', '', 'demarrer', () => ouvrirSeance(p.id))));

    const bande = el('ul', { class: 'c-semaine' }, ...sem.jours.map((k) => {
      const q = infoJour(k), nomJ = JOURS[jourSemaine(k)];
      return el('li', { class: k === d ? 'jour' : '' }, el('span', { class: 'libelle', text: nomJ.charAt(0).toUpperCase() }), el('span', { class: k === d && !q.faits.length ? '' : `c-${q.couleur}`, role: 'img', 'aria-label': `${nomJ} : ${q.mot.toLowerCase()}` }, icone(q.ic)));
    }));
    blocs.push(bloc(entre(val(p && p.avant ? 'Première semaine' : 'Cette semaine'), val(`${pluriel(sem.faites, 'séance')} sur ${sem.prevues}`)), bande,
      liste(ligne('reporter', 'Voir la semaine ou reporter', '', () => aller('semaine')), ligne('ajouter', 'Faire une autre séance', '', () => aller('seances')))));

    const quotidiennes = plan.mesures.filter((m) => m.quotidien), t = totalRepas(etat.repas, d), cible = plan.nutrition || {};
    blocs.push(bloc(liste(
      ...quotidiennes.map((m) => { const v = (etat.mesures[m.id] || {})[d]; return ligne('progres', m.nom, v === undefined ? 'Pas encore noté aujourd’hui' : `${unite(v, m.unite, 2)} aujourd’hui`, () => aller('noter', { id: m.id })); }),
      quotidiennes.length ? null : ligne('progres', 'Mesures', '', () => aller('mesures')),
      ligne('repas', 'Repas', !t.repas ? 'Aucun repas noté' : t.attente === t.repas ? 'À chiffrer' : `${fr(t.kcal, 0)}${cible.kcal ? ` sur ${fr(cible.kcal, 0)}` : ''}${INSEC}kcal` + (t.attente ? `, ${t.attente} à chiffrer` : ''), () => aller('repas', { date: d })))));
    return { titre: 'Aujourd’hui', contenu: blocs };
  }

  function ecranSemaine() {
    const d = auj(), sem = semaine(), contenu = [], barre = [];
    for (const b of plan.objectifs_seances || []) {
      if (sem.numero < b.semaines[0] || sem.numero > b.semaines[1]) continue;
      const n = seancesFaites(plan, etat.journal, iso(jour(plan.debut) + 7 * (b.semaines[0] - 1)), d);
      contenu.push(bloc(progression(`Semaines ${b.semaines[0]} à ${b.semaines[1]}`, `${n} séance${n > 1 ? 's' : ''} sur ${b.cible}`, n / b.cible)));
    }
    contenu.push(bloc(liste(...sem.jours.map((k) => {
      const q = infoJour(k);
      return ligne('', maj(nomJour(k)), q.nom, q.p && q.p.id && !q.faits.length ? () => ouvrirSeance(q.p.id) : null, mot(q.ic, q.mot, q.couleur));
    }))));
    const p = effectif(prog(), etat.reports, d), fait = etat.journal.some((e) => e.date === d);
    const libre = p && p.id && !p.option && !p.reportDe && !fait && !etat.enCours ? prochainJourLibre(prog(), etat.reports, d) : null;
    if (libre) barre.push(bouton(`Reporter ${p.seance.nom} à ${dateFr(libre, { weekday: 'long' })}`, 'second', 'reporter', () => agir(`Séance reportée à ${nomJour(libre)}`, () => { etat.reports[d] = libre; })));
    if (p && p.reporteAu) barre.push(bouton('Annuler le report', 'second', 'annuler', () => agir('Report annulé', () => { delete etat.reports[d]; })));
    return { titre: `Semaine ${sem.numero}`, contenu, barre };
  }

  function ecranSeances() {
    const cette = [...new Set(semaine().jours.map((k) => { const q = effectif(prog(), etat.reports, k); return q && q.id; }).filter(Boolean))];
    const autres = Object.keys(plan.seances).filter((id) => !cette.includes(id)).sort((a, b) => !!plan.seances[b].compte - !!plan.seances[a].compte);
    const lignes = (ids) => bloc(liste(...ids.map((id) => ligne({ musculation: 'force', activite: 'cardio', routine: 'etirement' }[plan.seances[id].type], plan.seances[id].nom, resumeSeance(plan.seances[id]), () => ouvrirSeance(id)))));
    return { titre: 'Choisir une séance', contenu: [cette.length ? titre('Cette semaine') : null, cette.length ? lignes(cette) : null, autres.length ? titre('Les autres') : null, autres.length ? lignes(autres) : null] };
  }

  // ----- Mesures -----
  function ecranNoter({ id, date }) {
    const m = nomMesure(id), d = date || auj(), actuel = (etat.mesures[id] || {})[d], avant = derniere(id, d), o = objectifDe(id);
    const depart = actuel !== undefined ? actuel : avant ? avant.v : undefined;
    const r = reglage(m.nom + (m.unite ? ` en ${m.unite}` : ''), depart, { pas: pasMesure(m), effort: true, depart: o ? Math.round(interpole(o.jalons, d) * 10) / 10 : undefined });
    const autres = m.quotidien && !date ? plan.mesures.filter((x) => x.id !== id) : [];
    return { titre: m.nom, contenu: [
      bloc(date ? note(maj(nomJour(date))) : null, r, avant ? note(`${maj(ilYA(avant.date))} : ${unite(avant.v, m.unite, 2)}.`) : null, m.consigne ? note(m.consigne) : null),
      autres.length ? titre('Autres mesures') : null,
      autres.length ? bloc(liste(...autres.map(ligneMesure))) : null,
      !autres.length && pile.length > 1 && pile[pile.length - 2].vue !== 'mesure' ? bloc(liste(ligne('progres', 'Voir la courbe', '', () => aller('mesure', { id })))) : null,
      date ? bouton('Effacer cette mesure', 'danger', 'supprimer', () => agir('Mesure effacée', () => { delete etat.mesures[id][d]; }, revenir)) : null,
    ], barre: [bouton('Enregistrer la mesure', '', 'coche', () => {
      const v = r.lire(0.01, 100000, 'Saisis un nombre plus grand que zéro.');
      if (v !== null) agir(`Enregistré : ${unite(v, m.unite, 2)}`, () => { (etat.mesures[id] = etat.mesures[id] || {})[d] = v; }, revenir);
    })] };
  }
  const ligneMesure = (m) => { const x = derniere(m.id); return ligne('', m.nom, x ? maj(ilYA(x.date)) : 'Pas encore notée', () => aller('noter', { id: m.id }), x ? val(unite(x.v, m.unite, 2)) : null); };
  const ecranMesures = () => ({ titre: 'Mesures', contenu: [bloc(liste(...plan.mesures.map((m) => { const x = derniere(m.id); return ligne('', m.nom, x ? maj(ilYA(x.date)) : 'Pas encore notée', () => aller('mesure', { id: m.id }), x ? val(unite(x.v, m.unite, 2)) : null); })))] });

  const etatDuRythme = (o, d) => {
    const r = rythme(etat.mesures[o.mesure] || {}, d, o.jalons, (o.rythme || {}).mesures_min), sens = etatRythme(o, r, d);
    return { r, texte: conseil(o, r, d), pastille: { bon: () => pastille('reussi', 'fait', 'Rythme dans la cible'), rapide: () => pastille('attention', 'attention', 'Rythme rapide'), lent: () => pastille('', 'info', 'Rythme lent'), attente: () => pastille('', 'avenir', 'Rythme à venir') }[sens]() };
  };
  function ecranMesure({ id }) {
    const m = nomMesure(id), valeurs = etat.mesures[id] || {}, o = objectifDe(id), dates = Object.keys(valeurs).sort(), der = dates[dates.length - 1], blocs = [];
    if (!der) blocs.push(bloc(titre('Aucune mesure'), corps('La courbe apparaît dès la première mesure.')));
    if (der || o) blocs.push(bloc(
      der ? entre(note(dateCourte(der) + (m.quotidien ? ', moyenne sur 7 jours' : '')), el('span', { class: 'chiffre-saisie', text: unite(m.quotidien ? moyenne7(valeurs, der) : valeurs[der], m.unite) })) : null,
      courbe(valeurs, o, !!m.quotidien, m.nom), o ? legende(!!o.zone) : null,
      o && o.zone ? note(`Zone visée : ${fr(o.zone[0])} à ${unite(o.zone[1], m.unite)}.`) : null));
    if (o && o.rythme) { const e = etatDuRythme(o, auj()); blocs.push(bloc(e.pastille, e.r === null ? null : val(`${unite(e.r, m.unite, 2)} par semaine, sur 3 semaines`), corps(e.texte))); }
    if (der) blocs.push(bloc(titre('Dernières mesures'), liste(...dates.slice(-14).reverse().map((d) => ligne('', dateCourte(d), '', () => aller('noter', { id, date: d }), val(unite(valeurs[d], m.unite, 2)))))));
    return { titre: m.nom, contenu: blocs, barre: [bouton('Noter une mesure', '', 'ajouter', () => aller('noter', { id }))] };
  }

  // Courbe : mesures en trait plein, plan en pointillé, zone visée en fond.
  function courbe(valeurs, objectif, lisser, nom) {
    const L = 326, H = 200, g = 56, dr = 8, ht = 16, bs = 42, dates = Object.keys(valeurs).sort(), jalons = objectif ? objectif.jalons : null;
    const svg = document.createElementNS(NS, 'svg');
    const trace = (balise, attrs, texte) => { const e = document.createElementNS(NS, balise); for (const k in attrs) e.setAttribute(k, attrs[k]); if (texte !== undefined) e.textContent = texte; svg.appendChild(e); };
    const lue = (d) => (lisser ? moyenne7(valeurs, d) : valeurs[d]);
    const tous = dates.map(lue).concat(jalons ? jalons.map((j) => j[1]) : [], objectif && objectif.zone ? objectif.zone : []);
    const t = graduations(Math.min(...tous), Math.max(...tous)), bas = t[0], haut = t[t.length - 1];
    const d0 = Math.min(...[jalons && jalons[0][0], dates[0]].filter(Boolean).map(jour)), d1 = Math.max(d0 + 28, ...[jalons && jalons[jalons.length - 1][0], dates[dates.length - 1]].filter(Boolean).map(jour));
    const x = (d) => g + (jour(d) - d0) / (d1 - d0) * (L - g - dr), y = (v) => ht + (haut - v) / (haut - bas) * (H - ht - bs);
    const chemin = (pts) => pts.map(([d, v], i) => `${i ? 'L' : 'M'}${x(d).toFixed(1)} ${y(v).toFixed(1)}`).join('');
    for (const [k, v] of Object.entries({ class: 'c-courbe', viewBox: `0 0 ${L} ${H}`, role: 'img', 'aria-label': `${nom} du ${dateCourte(iso(d0))} au ${dateCourte(iso(d1))}` + (dates.length ? `, dernière valeur ${fr(lue(dates[dates.length - 1]))}` : '') })) svg.setAttribute(k, v);
    if (objectif && objectif.zone) trace('rect', { x: g, y: y(objectif.zone[1]), width: L - g - dr, height: y(objectif.zone[0]) - y(objectif.zone[1]), fill: 'var(--reussi-doux)' });
    for (const v of t) { trace('line', { x1: g, x2: L - dr, y1: y(v), y2: y(v), stroke: 'var(--trait)' }); trace('text', { x: g - 12, y: y(v) + 6, 'text-anchor': 'end' }, fr(v, 2)); }
    const memeAn = iso(d0).slice(0, 4) === iso(d1).slice(0, 4), borne = (n) => dateFr(iso(n), d1 - d0 > 100 ? (memeAn ? { month: 'short' } : { month: 'short', year: 'numeric' }) : { day: 'numeric', month: 'short' });
    trace('text', { x: g, y: H - 14 }, borne(d0)); trace('text', { x: L - dr, y: H - 14, 'text-anchor': 'end' }, borne(d1));
    if (jalons) trace('path', { d: chemin(jalons), fill: 'none', stroke: 'var(--texte-second)', 'stroke-width': 2, 'stroke-dasharray': '2 6', 'stroke-linecap': 'round' });
    if (dates.length) {
      trace('path', { d: chemin(dates.map((d) => [d, lue(d)])), fill: 'none', stroke: 'var(--texte)', 'stroke-width': 3, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
      const der = dates[dates.length - 1];
      trace('circle', { cx: x(der), cy: y(lue(der)), r: 7, fill: 'var(--texte)', stroke: 'var(--surface)', 'stroke-width': 2 });
    }
    return svg;
  }
  function legende(zone) {
    const un = (texte, balise, attrs) => { const s = document.createElementNS(NS, 'svg'), e = document.createElementNS(NS, balise); s.setAttribute('viewBox', '0 0 32 16'); s.setAttribute('aria-hidden', 'true'); for (const k in attrs) e.setAttribute(k, attrs[k]); s.append(e); return el('span', { class: 'c-mot' }, s, texte); };
    return el('div', { class: 'c-legende note' }, un('Mesures', 'path', { d: 'M2 8H30', stroke: 'var(--texte)', 'stroke-width': 3 }), un('Plan', 'path', { d: 'M2 8H30', stroke: 'var(--texte-second)', 'stroke-width': 2, 'stroke-dasharray': '2 6', 'stroke-linecap': 'round' }),
      zone ? un('Zone visée', 'rect', { x: 0.5, y: 0.5, width: 31, height: 15, fill: 'var(--reussi-doux)', stroke: 'var(--reussi)' }) : null);
  }

  // ----- Dictée et calcul par le script Google de la personne -----
  // L'adresse et le code restent à part : ils ne partent pas avec les données copiées ou sauvegardées.
  const CLE_SCRIPT = 'suivi2027:script';
  const branche = () => { try { const s = JSON.parse(localStorage.getItem(CLE_SCRIPT)); return s && s.url && s.code ? s : null; } catch (e) { return null; } };
  let micro = null, ecoute = '', brouillon = '';
  const enCalcul = new Set();
  async function demander(demande) {
    const s = branche();
    const o = await (await fetch(s.url, { method: 'POST', body: JSON.stringify(Object.assign({ code: s.code }, demande)), signal: AbortSignal.timeout(60000) })).json();
    if (o.erreur) throw new Error(o.erreur);
    return o;
  }
  const motifEchec = (e) => (e.name === 'Error' ? e.message : 'Pas de réponse du script. Vérifie ta connexion et son adresse.');
  const enBase64 = (blob) => new Promise((ok, ko) => { const l = new FileReader(); l.onload = () => ok(String(l.result).split(',')[1] || ''); l.onerror = ko; l.readAsDataURL(blob); });
  async function basculerMicro() {
    if (micro) { micro.stop(); return; }
    if (ecoute) return;
    ecoute = 'Ouverture du micro…';
    let flux, m;
    try { flux = await navigator.mediaDevices.getUserMedia({ audio: true }); m = new MediaRecorder(flux); } catch (e) {
      if (flux) flux.getTracks().forEach((t) => t.stop());
      ecoute = ''; message('Le micro est refusé. Autorise-le pour Cap 68.', 'alerte'); return;
    }
    const morceaux = [], fin = setTimeout(() => { if (m.state === 'recording') m.stop(); }, 120000);
    m.ondataavailable = (e) => morceaux.push(e.data);
    m.onstop = async () => {
      clearTimeout(fin); flux.getTracks().forEach((t) => t.stop());
      micro = null; ecoute = 'Transcription…'; afficher();
      let echec = '';
      try {
        const o = await demander({ action: 'transcrire', audio: await enBase64(new Blob(morceaux)), type: m.mimeType });
        brouillon = [brouillon.trim(), o.texte].filter(Boolean).join(' ');
      } catch (e) { echec = motifEchec(e); }
      ecoute = ''; afficher();
      if (echec) message(echec, 'alerte');
    };
    m.start(); micro = m; ecoute = ''; afficher();
  }
  async function chiffrerAuto(id) {
    const r = trouverRepas(id);
    if (!r || enCalcul.has(id)) return;
    enCalcul.add(id); afficher();
    let x;
    try { x = lireRepas(JSON.stringify(await demander({ action: 'chiffrer', id, texte: r.texte }))); } catch (e) { x = { erreur: motifEchec(e) }; }
    enCalcul.delete(id);
    const cible = trouverRepas(id);
    if (x.erreur || !cible) { afficher(); if (x.erreur) message(x.erreur, 'alerte'); return; }
    cible.lignes = x.lignes; enregistrer();
    if (ici().vue === 'repasEnvoi' && ici().p.id === id) remplacer('repasDetail', { id }); else afficher();
    message('Repas chiffré');
  }
  function ecranDictee() {
    const s = branche(), url = saisieTexte('Adresse du script', 'https://script.google.com/macros/s/…/exec', s ? s.url : '', null, true);
    const code = saisieTexte('Code', 'Le même que dans le script', s ? s.code : '');
    code.saisie.type = 'password';
    return { titre: 'Dictée et calcul', contenu: [
      bloc(titre(s ? 'Branché' : 'Pas encore branché'), corps('Ton script Google transcrit ta voix et calcule tes repas. Ta voix et tes repas passent par Google et Groq.'), url, code,
        bouton('Enregistrer', '', 'coche', () => {
          const u = url.saisie.value.trim(), c = code.saisie.value.trim();
          if (!/^https:\/\/script\.google\.com\/[\w./-]+\/exec$/.test(u)) { message('L’adresse doit commencer par https://script.google.com et finir par /exec.', 'alerte'); return; }
          if (!c) { message('Saisis le code du script.', 'alerte'); return; }
          localStorage.setItem(CLE_SCRIPT, JSON.stringify({ url: u, code: c }));
          message('Script branché'); revenir();
        })),
      s ? danger('Débrancher le script', 'Oui, débrancher', () => { localStorage.removeItem(CLE_SCRIPT); message('Script débranché'); revenir(); }) : null,
    ] };
  }

  // ----- Repas -----
  const totalLignes = (r, cle_) => (r.lignes || []).reduce((s, l) => s + (l[cle_] || 0), 0);
  const trouverRepas = (id) => etat.repas.find((r) => r.id === id);
  function ecranRepas({ date }) {
    const d = date || auj(), t = totalRepas(etat.repas, d), c = plan.nutrition || {}, duJour = etat.repas.filter((r) => r.date === d).reverse();
    const texte = saisieTexte('Ce que tu as mangé', 'Une demi-baguette, 100 g de jambon…', brouillon, (v) => { brouillon = v; }, true);
    const s = branche();
    const dicter = s ? bouton(micro ? 'Arrêter la dictée' : ecoute || 'Dicter', 'second', 'micro', basculerMicro) : null;
    if (dicter && ecoute) dicter.disabled = true;
    const ligneTotal = (nom, v, cible, u) => (cible ? progression(nom, `${fr(v, 0)} sur ${unite(cible, u, 0)}`, v / cible, 'neutre') : entre(val(nom), val(unite(v, u, 0))));
    return { titre: d === auj() ? 'Repas' : maj(nomJour(d)), contenu: [
      duJour.length || c.kcal ? bloc(ligneTotal('Calories', t.kcal, c.kcal, 'kcal'), ligneTotal('Protéines', t.proteines, c.proteines, 'g')) : null,
      bloc(texte, s ? null : note('Le micro du clavier permet de dicter.'), dicter, bouton('Noter ce repas', '', 'ajouter', () => {
        const x = texte.saisie.value.trim();
        if (!x) { message('Décris ton repas d’abord.', 'alerte'); return; }
        const id = 'r' + Date.now().toString(36);
        brouillon = '';
        agir('Repas noté', () => { etat.repas.push({ id, date: d, texte: x.slice(0, 1000), lignes: null }); });
        if (branche()) chiffrerAuto(id);
      })),
      duJour.length ? bloc(liste(...duJour.map((r) => ligne('', r.texte.length > 60 ? r.texte.slice(0, 57).trim() + '…' : r.texte, r.lignes ? `${unite(totalLignes(r, 'proteines'), 'g', 0)} de protéines` : '', () => aller(r.lignes ? 'repasDetail' : 'repasEnvoi', { id: r.id }), r.lignes ? val(unite(totalLignes(r, 'kcal'), 'kcal', 0)) : mot('attention', enCalcul.has(r.id) ? 'Calcul…' : 'À chiffrer', 'attention'))))) : null,
      d === auj() ? bouton('Voir les 7 derniers jours', 'discret', null, () => aller('repasSemaine')) : null,
    ] };
  }
  const repasDisparu = () => ({ titre: 'Repas', contenu: [bloc(corps('Ce repas n’existe plus.'))] });
  const supprimerRepas = (r) => bouton('Supprimer ce repas', 'danger', 'supprimer', () => agir('Repas supprimé', () => { etat.repas = etat.repas.filter((x) => x.id !== r.id); }, revenir));
  function ecranRepasEnvoi({ id }) {
    const r = trouverRepas(id);
    if (!r) return repasDisparu();
    const reponse = saisieTexte('Réponse de Claude', 'Colle la ligne reçue', '', null, true);
    return { titre: 'Chiffrer le repas', contenu: [
      bloc(corps(r.texte)),
      branche() ? bloc(bouton(enCalcul.has(id) ? 'Calcul en cours…' : 'Calculer avec mon script', '', 'coche', () => chiffrerAuto(id))) : null,
      bloc(el('p', { class: 'libelle', text: '1. Envoie le repas à Claude' }), bouton('Envoyer à Claude', '', 'lienexterne', async () => {
        const m = messageRepas(r);
        try { if (navigator.share) await navigator.share({ text: m }); else { await navigator.clipboard.writeText(m); message('Demande copiée. Colle-la dans Claude.'); } }
        catch (e) { if (e.name !== 'AbortError') message('Le téléphone a refusé l’envoi. Réessaie.', 'alerte'); }
      })),
      bloc(el('p', { class: 'libelle', text: '2. Colle sa réponse ici' }), reponse, bouton('Valider la réponse', 'second', 'coche', () => {
        const x = lireRepas(reponse.saisie.value);
        if (x.erreur) { message(x.erreur, 'alerte'); return; }
        const cible = trouverRepas(x.id) || r;
        agir('Repas chiffré', () => { cible.lignes = x.lignes; }, () => remplacer('repasDetail', { id: cible.id }));
      })),
      bouton('Chiffrer à la main', 'discret', null, () => { r.lignes = [{ nom: 'Repas entier', quantite: '', kcal: 0, proteines: 0 }]; enregistrer(); remplacer('repasDetail', { id }); aller('repasLigne', { id, i: 0 }); }),
      supprimerRepas(r),
    ] };
  }
  function ecranRepasDetail({ id }) {
    const r = trouverRepas(id);
    if (!r || !r.lignes) return repasDisparu();
    return { titre: 'Détail du repas', contenu: [
      bloc(entre(cle(fr(totalLignes(r, 'kcal'), 0), 'kcal'), val(`${unite(totalLignes(r, 'proteines'), 'g', 0)} de protéines`)), corps(r.texte), note(`Estimation : compte 20 à 30${INSEC}% d’écart possible.`)),
      r.lignes.length ? bloc(titre('Aliments'), note('Touche une ligne pour la corriger.'), liste(...r.lignes.map((l, i) => ligne('', l.nom, l.quantite, () => aller('repasLigne', { id, i }), val(unite(l.kcal, 'kcal', 0)))))) : null,
      supprimerRepas(r),
    ] };
  }
  function ecranRepasLigne({ id, i }) {
    const r = trouverRepas(id), l = r && r.lignes && r.lignes[i];
    if (!l) return repasDisparu();
    const kcal = reglage('Calories en kcal', l.kcal, { pas: 10 }), prot = reglage('Protéines en g', l.proteines, { pas: 1 });
    return { titre: l.nom, contenu: [bloc(l.quantite ? note(l.quantite) : null, kcal, prot),
      r.lignes.length > 1 ? bouton('Retirer cet aliment', 'danger', 'supprimer', () => agir('Aliment retiré', () => { r.lignes.splice(i, 1); }, revenir)) : null],
    barre: [bouton('Enregistrer la correction', '', 'coche', () => {
      const a = kcal.lire(0, 5000, 'Saisis des calories entre 0 et 5 000.'); if (a === null) return;
      const b = prot.lire(0, 500, 'Saisis des protéines entre 0 et 500 g.'); if (b === null) return;
      agir('Correction enregistrée', () => { l.kcal = a; l.proteines = b; }, revenir);
    })] };
  }
  function ecranRepasSemaine() {
    const jours = [];
    for (let i = 1; i <= 7; i++) { const d = iso(jour(auj()) - i); jours.push({ d, t: totalRepas(etat.repas, d) }); }
    const pleins = jours.filter((x) => x.t.repas > x.t.attente), moyenne = (c) => pleins.reduce((s, x) => s + x.t[c], 0) / pleins.length;
    return { titre: '7 derniers jours', contenu: [
      pleins.length ? bloc(el('p', { class: 'libelle', text: 'En moyenne par jour noté' }), cle(fr(moyenne('kcal'), 0), 'kcal'), corps(`${unite(moyenne('proteines'), 'g', 0)} de protéines`)) : null,
      bloc(liste(...jours.map(({ d, t }) => ligne('', maj(nomJour(d)), t.repas ? `${unite(t.proteines, 'g', 0)} de protéines` + (t.attente ? `, ${t.attente} à chiffrer` : '') : 'Rien de noté', () => aller('repas', { date: d }), t.repas ? val(unite(t.kcal, 'kcal', 0)) : null)))),
    ] };
  }

  // ----- Séance -----
  // Valeurs d'une séance en cours : « exo-série-kg » et « exo-série-reps ». Une série compte comme faite dès que
  // ses répétitions sont écrites ; avant cela, le brouillon est gardé sous « exo-série-essai ».
  const emplacements = (c, s) => s.exercices.concat(((c && c.valeurs.ajouts) || []).map((id) => ({ id, series: 3, reps: '8 à 12' })));
  const nbSeries = (c, e) => Math.max(e.series, +((c && c.valeurs[`n-${e.id}`]) || 0));
  const repsFaites = (c, e, i) => (c ? nombre(c.valeurs[`${e.id}-${i}-reps`], 1, 10000) : null);
  const exoFait = (c, e) => (c && c.valeurs[`r-${e.id}`]) || e.id;
  const comptees = (c, e) => { let n = 0; for (let i = 0; i < nbSeries(c, e); i++) if (repsFaites(c, e, i) !== null) n++; return n; };
  const serieFaite = (c, e) => comptees(c, e) >= nbSeries(c, e);
  const conseilDe = (e, id) => chargeConseillee(e, dernierePerf(etat.journal, id, null), nomExo(id).pas);
  const aDesValeurs = (c) => !!c && Object.entries(c.valeurs).some(([k, v]) => /-reps$|^f-|^e-/.test(k) && v);
  function demarrer(id) { etat.enCours = { id, date: auj(), valeurs: {} }; enregistrer(); }
  const cours = (id) => (etat.enCours && etat.enCours.id === id ? etat.enCours : null);
  const assurer = (id) => { if (!cours(id)) demarrer(id); return etat.enCours; };
  const autreEnCours = (id) => etat.enCours && etat.enCours.id !== id && plan.seances[etat.enCours.id];
  const blocAutre = (autre) => bloc(pastille('attention', 'attention', 'Une séance est déjà en cours'), corps(`Termine ou abandonne d’abord « ${autre.nom} ».`));
  const abandonner = () => bouton('Abandonner la séance', 'danger', 'effacer', () => agir('Séance abandonnée', () => { etat.enCours = null; }, () => racine('jour')));

  function ecranApercu({ id }) {
    const s = plan.seances[id], c = cours(id), autre = autreEnCours(id), empl = emplacements(c, s), suite = empl.findIndex((e) => !serieFaite(c, e));
    const contenu = [autre ? blocAutre(autre) : null, s.consigne ? bloc(corps(s.consigne)) : null, bloc(liste(
      ...empl.map((e, k) => {
        const x = nomExo(exoFait(c, e)), kg = conseilDe(e, x.id), n = comptees(c, e), nb = nbSeries(c, e);
        return ligne('', x.nom, `${nb} × ${e.reps}` + (kg ? `, ${unite(kg.kg, 'kg', 2)} conseillés` : ''), autre ? null : () => { assurer(id); aller('serie', { k }); }, n >= nb ? mot('fait', 'Fait', 'reussi') : n ? mot('encours', `${n} sur ${nb}`, 'lien') : null);
      }),
      autre ? null : ligne('ajouter', 'Ajouter un exercice', '', () => { assurer(id); aller('exercices', { pour: 'ajout' }); }))), c ? abandonner() : null];
    const barre = autre ? [bouton(`Reprendre ${autre.nom}`, 'effort', 'demarrer', () => { racine('jour'); reprendre(); })]
      : suite < 0 ? [bouton('Passer au bilan', 'effort', 'coche', () => aller('bilan'))]
        : [bouton(`${aDesValeurs(c) ? 'Continuer' : 'Commencer'} : ${mini(nomExo(exoFait(c, empl[suite])).nom)}`, 'effort', 'demarrer', () => { assurer(id); aller('serie', { k: suite }); }),
          aDesValeurs(c) ? bouton('Passer au bilan', 'second', 'coche', () => aller('bilan')) : null];
    return { titre: s.nom, contenu, barre, seance: true };
  }

  let ouverte = null; // série déjà faite que l'on corrige : {k, i}
  function ecranSerie({ k }) {
    const c = etat.enCours, s = c && plan.seances[c.id], empl = s && s.exercices ? emplacements(c, s) : [], e = empl[k];
    if (!e) return { titre: 'Séance', contenu: [bloc(corps('Cette séance n’est plus en cours.'))] };
    const x = nomExo(exoFait(c, e)), nb = nbSeries(c, e), avant = dernierePerf(etat.journal, x.id, null), conseille = conseilDe(e, x.id), secondes = /s$/.test(e.reps);
    if (ouverte && ouverte.k !== k) ouverte = null;
    const repos = c.repos && c.repos.fin > Date.now();
    let courante = ouverte ? ouverte.i : -1;
    if (courante < 0 && !repos) for (let i = 0; i < nb && courante < 0; i++) if (repsFaites(c, e, i) === null) courante = i;
    const cleKg = (i) => `${e.id}-${i}-kg`, avantSerie = (i) => avant && avant.series[Math.min(i, avant.series.length - 1)];
    const kgPour = (i) => { const v = nombre(c.valeurs[cleKg(i)], 0, 1000); if (v !== null) return v; if (i > 0) return kgPour(i - 1); return conseille ? conseille.kg : avant ? avant.series[0].kg : null; };
    const lignesAvant = [], lignesApres = [];
    let boite = null, lireKg = null, lireReps = null;
    for (let i = 0; i < nb; i++) {
      const reps = repsFaites(c, e, i), kg = kgPour(i);
      if (i === courante) {
        const f = fourchette(e.reps), prevues = c.valeurs[`${e.id}-${i}-essai`] || reps || (avantSerie(i) || {}).reps || (i > 0 && repsFaites(c, e, i - 1)) || (f ? f[0] : parseInt(e.reps, 10)) || null;
        const cible = conseille && i === 0 ? conseille.raison : `Vise ${e.reps}${secondes ? '' : ' répétitions'}.`;
        lireKg = secondes && !kg ? null : reglage('Charge en kg', kg, { pas: (v, sens) => x.pas || pasCharge(v, sens), effort: true, change: (v) => { if (reps === null) { c.valeurs[cleKg(i)] = v; enregistrer(); } } });
        lireReps = reglage(secondes ? 'Durée en secondes' : 'Répétitions', prevues, { pas: secondes ? 5 : 1, effort: true, change: (v) => { if (reps === null) { c.valeurs[`${e.id}-${i}-essai`] = v; enregistrer(); } } });
        boite = el('div', { class: 'c-maintenant' }, el('div', { class: 'c-pile-serree' }, el('span', { class: 'titre-bloc', text: `Série ${i + 1} sur ${nb}` }), el('span', { class: 'note', text: cible })), lireKg, lireReps,
          reps !== null ? bouton('Effacer cette série', 'discret', null, () => agir(`Série ${i + 1} effacée`, () => { delete c.valeurs[`${e.id}-${i}-reps`]; delete c.valeurs[`${e.id}-${i}-ex`]; ouverte = null; })) : null);
      } else (boite ? lignesApres : lignesAvant).push(reps !== null
        ? ligne('', perf({ kg: kg || 0, reps }, secondes), `Série ${i + 1}`, () => { ouverte = { k, i }; afficher(); montrer(); }, mot('fait', 'Faite', 'reussi'), true)
        : ligne('', kg ? unite(kg, 'kg', 2) : e.reps, `Série ${i + 1}`, null, mot('avenir', 'À venir', 'second'), true));
    }
    const valider = (i) => {
      const kg = lireKg ? (lireKg.querySelector('input').value.trim() ? lireKg.lire(0, 1000, 'Saisis une charge entre 0 et 1 000 kg.') : 0) : 0; if (kg === null) return;
      const reps = lireReps.lire(1, 10000, secondes ? 'Saisis la durée en secondes.' : 'Saisis le nombre de répétitions.'); if (reps === null) return;
      const correction = !!ouverte;
      c.valeurs[cleKg(i)] = texteNombre(kg); c.valeurs[`${e.id}-${i}-reps`] = String(reps); c.valeurs[`${e.id}-${i}-ex`] = c.valeurs[`${e.id}-${i}-ex`] || x.id;
      delete c.valeurs[`${e.id}-${i}-essai`];
      ouverte = null; avis = null;
      if (!correction && empl.some((q) => !serieFaite(c, q))) lancerMinuteur(s.repos || 90, 'Repos');
      enregistrer(); afficher(); montrer();
    };
    const suite = empl.findIndex((q, j) => j > k && !serieFaite(c, q)), autre = suite >= 0 ? suite : empl.findIndex((q, j) => j !== k && !serieFaite(c, q));
    const nomSuite = autre >= 0 ? mini(nomExo(exoFait(c, empl[autre])).nom) : '', allerSuite = () => { arreterMinuteur(); remplacer('serie', { k: autre }); };
    let barre;
    if (courante >= 0) barre = [bouton(ouverte ? `Enregistrer la série ${courante + 1}` : `Valider la série ${courante + 1}`, 'effort', 'coche', () => valider(courante))];
    else if (repos) barre = minuteurEnBarre(serieFaite(c, e) && autre >= 0 ? `Passer à : ${nomSuite}` : 'Passer le repos', () => { if (serieFaite(c, e) && autre >= 0) allerSuite(); else { arreterMinuteur(); afficher(); montrer(); } });
    else barre = [autre >= 0 ? bouton(`Passer à : ${nomSuite}`, 'effort', 'demarrer', allerSuite) : bouton('Passer au bilan', 'effort', 'coche', () => aller('bilan'))];
    const passe = avant ? `Dernière fois, le ${dateCourte(avant.date)} : ${perfs(avant.series, secondes)}.` : 'Première fois : commence léger.';
    return { titre: `Exercice ${k + 1} sur ${empl.length}`, seance: true, barre, contenu: [
      bloc(titre(x.nom), note(passe), lignesAvant.length ? liste(...lignesAvant) : null, boite, lignesApres.length ? liste(...lignesApres) : null),
      bloc(liste(
        ligne('remplacer', 'Remplacer l’exercice', '', () => aller('remplacer', { k })),
        ligne('info', 'Voir la consigne', '', () => aller('consigne', { id: x.id })),
        ligne('ajouter', 'Ajouter une série', '', () => agir('Série ajoutée', () => { c.valeurs[`n-${e.id}`] = nb + 1; })),
        autre >= 0 && !serieFaite(c, e) ? ligne('reporter', 'Faire un autre exercice d’abord', '', () => revenir()) : null))] };
  }
  const montrer = () => { const m = document.querySelector('.c-maintenant'); if (m) m.scrollIntoView({ block: 'nearest' }); };

  // Minuteur : il garde l'heure de fin, donc il reste juste si l'app passe en arrière-plan.
  let tic = null, veille = null;
  function lancerMinuteur(secondes, nom) {
    etat.enCours.repos = { fin: Date.now() + secondes * 1000, nom };
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then((v) => { if (etat.enCours && etat.enCours.repos) veille = v; else v.release(); }).catch(() => {});
  }
  function arreterMinuteur() {
    clearInterval(tic); tic = null;
    if (veille) { veille.release().catch(() => {}); veille = null; }
    if (etat.enCours && etat.enCours.repos) { delete etat.enCours.repos; enregistrer(); }
  }
  function minuteurEnBarre(texte, passer) {
    const affiche = el('span', { class: 'chiffre-geant', role: 'timer' });
    clearInterval(tic);
    const dire = () => {
      const r = etat.enCours && etat.enCours.repos, reste = r ? Math.ceil((r.fin - Date.now()) / 1000) : 0;
      if (reste > 0) { affiche.textContent = `${Math.floor(reste / 60)}:${String(reste % 60).padStart(2, '0')}`; return; }
      const nom = (r && r.nom) || 'Repos';
      arreterMinuteur();
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      message(`${nom} terminé`);
      if (affiche.isConnected) { afficher(); montrer(); }
    };
    tic = setInterval(dire, 250);
    dire();
    return [el('div', { class: 'c-minuteur' }, el('div', { class: 'c-pile' }, el('span', { class: 'c-mot libelle' }, icone('minuteur'), el('span', { text: etat.enCours.repos.nom })), affiche),
      bouton('+ 30 s', 'second effort', null, () => { if (etat.enCours.repos) { etat.enCours.repos.fin += 30000; enregistrer(); dire(); } })),
    bouton(texte, 'effort', null, passer)];
  }

  function ecranRemplacer({ k }) {
    const c = etat.enCours, e = emplacements(c, plan.seances[c.id])[k], fait = exoFait(c, e);
    const choix = [e.id].concat(nomExo(e.id).remplacements || []).filter((id) => id !== fait);
    return { titre: 'Remplacer l’exercice', seance: true, contenu: [corps(`À la place de : ${mini(nomExo(fait).nom)}. Les séries déjà faites sont gardées.`), bloc(liste(
      ...choix.map((id) => { const a = dernierePerf(etat.journal, id, null); return ligne('force', nomExo(id).nom, a ? `Dernière fois : ${perf(a.series[a.series.length - 1], enSecondes(id))}` : 'Jamais fait', () => { remplacerExo(e, id); revenir(); }); }),
      ligne('chercher', 'Chercher un autre exercice', '', () => aller('exercices', { pour: 'remplacer', k }))))] };
  }
  function remplacerExo(e, id) {
    const v = etat.enCours.valeurs, ancien = exoFait(etat.enCours, e);
    for (let i = 0; i < nbSeries(etat.enCours, e); i++) {
      if (repsFaites(etat.enCours, e, i) !== null) v[`${e.id}-${i}-ex`] = v[`${e.id}-${i}-ex`] || ancien;
      else { delete v[`${e.id}-${i}-kg`]; delete v[`${e.id}-${i}-essai`]; }
    }
    v[`r-${e.id}`] = id; ouverte = null; enregistrer();
  }
  function ecranConsigne({ id }) {
    const x = nomExo(id);
    return { titre: x.nom, seance: true, contenu: [bloc(titre('Consigne'), corps(x.consigne || 'Le plan ne donne pas de consigne pour cet exercice.')),
      bloc(liste(ligne('exercices', 'Chercher sa fiche', 'Étapes et animation', () => { recherche = x.nom; typeChoisi = ''; muscleChoisi = ''; aller('exercices', { pour: 'lecture' }); }),
        record(etat.journal, id) ? ligne('record', 'Ma progression', '', () => aller('force', { id })) : null))] };
  }

  // Activité (durée, distance…) ou routine (éléments à cocher).
  function ecranFaire({ id }) {
    const s = plan.seances[id], c = cours(id), autre = autreEnCours(id), v = (c && c.valeurs) || {}, contenu = [autre ? blocAutre(autre) : null, s.consigne ? bloc(corps(s.consigne)) : null];
    if (autre) return { titre: s.nom, seance: true, contenu, barre: [bouton(`Reprendre ${autre.nom}`, 'effort', 'demarrer', () => { racine('jour'); reprendre(); })] };
    const abandon = aDesValeurs(c) ? abandonner() : null;
    if (s.type === 'routine') {
      const change = (i) => { const x = assurer(id).valeurs; x[`e-${i}`] = !x[`e-${i}`]; enregistrer(); afficher(); };
      contenu.push(corps('Touche une ligne quand elle est faite.'), bloc(liste(...s.elements.map((e, i) => el('button', { type: 'button', class: 'c-ligne', 'aria-pressed': String(!!v[`e-${i}`]), onclick: () => change(i) },
        el('span', { class: v[`e-${i}`] ? 'c-reussi' : 'c-lien' }, icone(v[`e-${i}`] ? 'fait' : 'avenir')), el('span', { class: 'corps-ligne' }, el('span', { class: 'libelle', text: e.nom }), e.dose ? el('span', { class: 'note c-second', text: e.dose }) : null), v[`e-${i}`] ? el('span', { class: 'onglet c-reussi', text: 'Fait' }) : null)))), abandon);
      if (c && c.repos && c.repos.fin > Date.now()) return { titre: s.nom, seance: true, contenu, barre: minuteurEnBarre('Arrêter', () => { arreterMinuteur(); afficher(); }) };
      const duree = s.elements.map((e, i) => (v[`e-${i}`] ? 0 : secondesDe(e.dose))).find(Boolean);
      return { titre: s.nom, seance: true, contenu, barre: [duree ? bouton(`Lancer ${duree < 120 && duree !== 60 ? `${duree} s` : `${fr(duree / 60)} min`}`, 'second effort', 'minuteur', () => { assurer(id); lancerMinuteur(duree, 'Chrono'); enregistrer(); afficher(); }) : null, bouton('Passer au bilan', 'effort', 'coche', () => { assurer(id); aller('bilan'); })] };
    }
    const a = (plan.activites || []).find((q) => q.id === s.activite) || { champs: [] }, avant = [...etat.journal].reverse().find((e) => e.activite === s.activite && e.champs) || { champs: {} };
    const champs = a.champs.map((f) => [f, reglage(f.nom + (f.unite ? ` en ${f.unite}` : ''), v['f-' + f.id] !== undefined ? v['f-' + f.id] : avant.champs[f.id], { pas: f.pas || (f.unite === 'm' ? 100 : f.id === 'duree' ? 5 : pasMesure(f)), change: (t) => { assurer(id).valeurs['f-' + f.id] = t; enregistrer(); } })]);
    contenu.push(bloc(...champs.map((x) => x[1])), Object.keys(avant.champs).length ? note(`Les valeurs affichées sont celles du ${dateCourte(avant.date)}.`) : null, abandon);
    return { titre: s.nom, seance: true, contenu, barre: [bouton('Passer au bilan', 'effort', 'coche', () => {
      const x = assurer(id).valeurs;
      for (const [f, r] of champs) x['f-' + f.id] = r.querySelector('input').value;
      enregistrer(); aller('bilan');
    })] };
  }

  // Ligne de journal correspondant à la séance en cours : {entree} ou {erreur}.
  function construire() {
    const c = etat.enCours, s = plan.seances[c.id], e0 = { date: c.date, seance: c.id, nom: s.nom, type: s.type };
    if (s.type === 'musculation') {
      e0.series = [];
      for (const e of emplacements(c, s)) for (let i = 0; i < nbSeries(c, e); i++) {
        const reps = repsFaites(c, e, i), kg = nombre(c.valeurs[`${e.id}-${i}-kg`], 0, 1000);
        if (reps !== null) e0.series.push({ ex: c.valeurs[`${e.id}-${i}-ex`] || exoFait(c, e), kg: kg || 0, reps });
      }
      if (!e0.series.length) return { erreur: 'Valide au moins une série avant de terminer.' };
    } else {
      if (s.type === 'routine') {
        e0.total = s.elements.length;
        e0.faits = s.elements.filter((e, i) => c.valeurs[`e-${i}`]).length;
        if (!e0.faits) return { erreur: 'Coche au moins une ligne avant de terminer.' };
      }
      e0.activite = s.activite;
      e0.champs = {};
      for (const f of ((plan.activites || []).find((q) => q.id === s.activite) || { champs: [] }).champs) { const v = nombre(c.valeurs['f-' + f.id], 0, 1000000); if (v !== null) e0.champs[f.id] = v; }
      if (s.type !== 'routine' && !Object.keys(e0.champs).length) return { erreur: 'Saisis au moins une valeur, par exemple la durée.' };
    }
    const effort = nombre(c.valeurs.effort, 1, 10);
    if (effort !== null) e0.effort = effort;
    if (c.valeurs.note) e0.note = String(c.valeurs.note).slice(0, 300);
    return { entree: e0 };
  }
  function ecranBilan() {
    const c = etat.enCours;
    if (!c) return { titre: 'Bilan', contenu: [bloc(corps('Aucune séance en cours.'))] };
    const s = plan.seances[c.id], b = construire(), series = b.entree && b.entree.series;
    const battus = [...new Set((series || []).map((q) => q.ex))].filter((id) => { const ancien = record(etat.journal, id), nouveau = record([b.entree], id); return ancien && nouveau && nouveau.kg > ancien.kg; });
    const meilleure = (id) => series.filter((q) => q.ex === id).reduce((a, q) => (unRM(q.kg, q.reps) > unRM(a.kg, a.reps) ? q : a));
    const noteLibre = saisieTexte('Une note, si tu veux', 'Bien dormi, barre plus stable', c.valeurs.note, (v) => { c.valeurs.note = v; enregistrer(); });
    return { titre: `Bilan : ${s.nom}`, seance: true, contenu: [
      b.erreur ? bloc(pastille('attention', 'attention', 'Rien à enregistrer'), corps(b.erreur)) : null,
      series ? bloc(battus.length ? pastille('record', 'record', battus.length > 1 ? 'Nouveaux records' : 'Nouveau record') : null, ...battus.map((id) => val(`${nomExo(id).nom} : ${perf(meilleure(id))}`)), corps(`${pluriel(series.length, 'série')} ${series.length > 1 ? 'faites' : 'faite'}.`)) : null,
      b.entree && b.entree.total ? bloc(progression('Éléments faits', `${b.entree.faits} sur ${b.entree.total}`, b.entree.faits / b.entree.total)) : null,
      bloc(val('Effort ressenti'), echelle('Effort ressenti, de 1 à 10', nombre(c.valeurs.effort, 1, 10), (n) => { c.valeurs.effort = String(n); enregistrer(); }), el('p', { class: 'note', text: '1 : très facile. 10 : impossible de faire plus.' })),
      noteLibre, bloc(liste(ligne('erreur', 'Signaler une douleur', '', () => aller('douleur')))),
    ], barre: [b.erreur ? null : bouton('Terminer la séance', 'effort', 'coche', () => {
      const r = construire();
      agir('Séance enregistrée', () => {
        etat.journal.push(r.entree);
        etat.journal.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
        arreterMinuteur(); etat.enCours = null;
      }, () => racine('jour'));
    })] };
  }

  // ----- Exercices : des fiches libres chargées depuis leur source, puis gardées sur le téléphone -----
  const BIBLIO = { base: 'https://raw.githubusercontent.com/hasaneyldrm/exercises-dataset/main/data/', lien: 'https://github.com/hasaneyldrm/exercises-dataset',
    credit: 'Fiches d’exercices © MoveKit (movekit.com), licence CC BY 4.0. Contenu réduit et remis en forme.' };
  const TYPES = [['', 'Tous', ''], ['force', 'Force', 'force'], ['cardio', 'Cardio', 'cardio'], ['saut', 'Sauts', 'equilibre'], ['etirement', 'Étirement', 'etirement']];
  let biblio = null, biblioEtat = '', recherche = '', muscleChoisi = '', typeChoisi = '';
  const biblioComplete = () => !!biblio && !!biblio[0] && !!biblio[0].type;
  async function chargerBiblio() {
    biblioEtat = 'charge';
    try {
      const [brut, trad] = await Promise.all(['exercises.json', 'i18n/fr.json'].map(async (f) => (await fetch(BIBLIO.base + f)).json()));
      const tab = (t) => (Array.isArray(t) ? t : []);
      biblio = brut.map((e) => {
        const t = trad.exercises[e.slug] || {}, m = tab(e.movementPattern);
        return { id: e.slug, nom: t.name || e.name, alias: tab(t.aliases), desc: t.description || '', etapes: tab(t.instructions),
          type: m.includes('Cardio') ? 'cardio' : m.includes('Plyometric') ? 'saut' : m.includes('Stretch') || m.includes('Mobility') ? 'etirement' : 'force',
          muscles: tab(e.primaryMuscles).map((q) => trad.muscles[q] || q), materiel: tab(e.equipment).map((q) => trad.equipment[q] || q), url: e.url };
      }).sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
      biblioEtat = 'prete';
      try { localStorage.setItem(CLE_BIBLIO, JSON.stringify(biblio)); } catch (e) { /* pas assez de place : on rechargera la prochaine fois */ }
    } catch (e) { biblioEtat = 'erreur'; }
    if (['exercices', 'fiche', 'muscles'].includes(ici().vue) && !enSaisie()) afficher();
  }
  // Rend true si la bibliothèque est prête ; sinon lance le chargement.
  function biblioPrete() {
    if (!biblio) { try { biblio = JSON.parse(localStorage.getItem(CLE_BIBLIO) || 'null'); } catch (e) { biblio = null; } }
    if (!biblioComplete() && !biblioEtat) chargerBiblio();
    return !!biblio;
  }
  const credit = () => el('p', { class: 'note c-second c-credit' }, BIBLIO.credit);
  const source = () => lien('Voir la source des fiches', 'discret', 'lienexterne', BIBLIO.lien, { target: '_blank', rel: 'noopener' });
  function ecranExercices(p) {
    const enSeance = !!p.pour, c = etat.enCours, nom = p.pour === 'remplacer' ? 'Choisir un exercice' : p.pour === 'ajout' ? 'Ajouter un exercice' : 'Exercices';
    if (!biblioPrete()) return { titre: nom, seance: enSeance, contenu: [biblioEtat === 'erreur'
      ? bloc(titre('Exercices non chargés'), corps('Vérifie ta connexion, puis réessaie. Ensuite, les fiches restent sur ton téléphone.'), bouton('Réessayer', '', null, () => { biblioEtat = ''; afficher(); }))
      : bloc(titre('Chargement des exercices…'), corps('Une seule fois : les fiches restent ensuite sur ton téléphone.'))] };
    const resultats = el('section', { class: 'c-bloc' });
    const remplir = () => {
      const trouves = chercher(typeChoisi ? biblio.filter((q) => q.type === typeChoisi) : biblio, recherche, muscleChoisi, biblio.length), vus = trouves.slice(0, 40);
      resultats.replaceChildren(note(trouves.length > 40 ? `${trouves.length} exercices. Voici les 40 premiers : précise ta recherche.` : trouves.length ? pluriel(trouves.length, 'exercice') : 'Aucun exercice trouvé. Essaie un autre mot ou enlève un filtre.'),
        ...(vus.length ? [liste(...vus.map((q) => ligne('', q.nom, q.muscles.join(', '), () => aller('fiche', { id: q.id, pour: p.pour, k: p.k }))))] : []));
    };
    remplir();
    const choix = el('div', { class: 'c-choix', role: 'group', 'aria-label': 'Type d’exercice' }, ...TYPES.map(([t, n, ic]) => el('button', { type: 'button', class: 'c-option bouton', 'aria-pressed': String(t === typeChoisi), onclick: () => { typeChoisi = t; afficher(); } }, t === typeChoisi ? icone('coche') : ic ? icone(ic) : null, el('span', { text: n }))));
    return { titre: nom, seance: enSeance, contenu: [
      p.pour === 'remplacer' && c ? corps(`À la place de : ${mini(nomExo(exoFait(c, emplacements(c, plan.seances[c.id])[p.k])).nom)}.`) : null,
      saisieTexte('Chercher un exercice', 'Squat, dos, hanches…', recherche, (v) => { recherche = v; remplir(); }),
      biblioComplete() ? choix : null,
      bloc(liste(ligne('', 'Muscle', muscleChoisi || 'Tous les muscles', () => aller('muscles', { pour: p.pour })))),
      resultats, credit(), source()] };
  }
  function ecranMuscles({ pour }) {
    const muscles = [...new Set((biblio || []).flatMap((q) => q.muscles))].sort((a, b) => a.localeCompare(b, 'fr'));
    return { titre: 'Muscle', seance: !!pour, contenu: [bloc(liste(...[''].concat(muscles).map((m) => ligne('', m || 'Tous les muscles', '', () => { muscleChoisi = m; revenir(); }, m === muscleChoisi ? mot('coche', 'Choisi', 'lien') : null))))] };
  }
  function ecranFiche({ id, pour, k }) {
    const e = (biblio || []).find((q) => q.id === id), c = etat.enCours, s = c && plan.seances[c.id];
    if (!e) return { titre: 'Exercice', contenu: [bloc(corps('Cette fiche n’est plus disponible.'))] };
    const lib = 'lib:' + e.id, type = TYPES.find((t) => t[0] && t[0] === e.type), rec = record(etat.journal, lib), barre = [];
    if (pour === 'remplacer' && s) barre.push(bouton('Choisir cet exercice', 'effort', 'coche', () => { etat.noms[lib] = e.nom; remplacerExo(emplacements(c, s)[k], lib); revenir(3); }));
    else if (pour !== 'lecture' && s && s.type === 'musculation') barre.push(bouton('Ajouter à la séance', pour ? 'effort' : '', 'ajouter', () => {
      const deja = emplacements(c, s).some((q) => q.id === lib);
      if (deja) { message('Cet exercice est déjà dans ta séance.', 'attention'); return; }
      agir(`Ajouté : ${mini(e.nom)}`, () => { c.valeurs.ajouts = (c.valeurs.ajouts || []).concat(lib); etat.noms[lib] = e.nom; }, pour === 'ajout' ? () => revenir(2) : afficher);
    }));
    const info = (t, d) => el('div', {}, el('dt', { class: 'note c-second', text: t }), el('dd', { class: 'corps', text: d }));
    return { titre: e.nom, seance: !!pour, barre, contenu: [
      bloc(type ? el('div', { class: 'c-mot c-second' }, icone(type[2]), el('span', { class: 'note', text: type[1] })) : null, e.desc ? corps(e.desc) : null,
        el('dl', { class: 'c-pile' }, e.muscles.length ? info('Muscles', e.muscles.join(', ')) : null, e.materiel.length ? info('Matériel', e.materiel.join(', ')) : null),
        /^https:\/\//.test(e.url || '') ? lien('Voir l’animation', 'second', 'lienexterne', e.url, { target: '_blank', rel: 'noopener' }) : null),
      e.etapes.length ? bloc(titre('Les étapes'), el('ol', { class: 'c-liste c-etapes' }, ...e.etapes.map((t, i) => el('li', {}, el('span', { class: 'libelle', text: i + 1 }), el('span', { class: 'corps', text: t }))))) : null,
      rec ? bloc(liste(ligne('record', 'Ma progression', `Force maximale estimée : ${unite(rec.kg, 'kg')}`, () => aller('force', { id: lib })))) : null,
      barre.length || pour ? null : note('Pour ajouter cet exercice, commence d’abord une séance de musculation.'), credit()] };
  }

  // ----- Progrès -----
  function ecranProgres() {
    const d = auj(), blocs = [], moisPasse = iso(jour(d) - 30);
    for (const o of plan.objectifs || []) {
      const m = nomMesure(o.mesure), der = derniere(o.mesure);
      if (!der) { blocs.push(bloc(titre(m.nom), corps('Note une première mesure pour commencer ta courbe.'), bouton('Noter une mesure', '', 'ajouter', () => aller('noter', { id: m.id })))); continue; }
      blocs.push(bloc(val(m.nom), entre(cle(fr(m.quotidien ? moyenne7(etat.mesures[m.id], der.date) : der.v), m.unite), o.rythme ? etatDuRythme(o, d).pastille : null),
        note(`${m.quotidien ? 'Moyenne sur 7 jours' : maj(ilYA(der.date))}. Plan : ${unite(interpole(o.jalons, d), m.unite)}.`), bouton('Voir la courbe', 'second', 'progres', () => aller('mesure', { id: m.id }))));
    }
    const exos = exosFaits(), recents = exos.filter((id) => { const r = record(etat.journal, id); return r && r.date > moisPasse && dernierePerf(etat.journal, id, r.date); }).length;
    const suivie = figuresSuivies()[0], f = suivie && plan.figures.find((q) => q.id === suivie), a = f && etatFigure(f, (etat.figures[f.id] || {}).etape);
    const tests = plan.tests || [], passes = tests.filter((t) => etat.tests.some((q) => q.id === t.id)).length, douleurs = etat.douleurs.filter((q) => q.date > iso(jour(d) - 7)).length;
    blocs.push(bloc(liste(
      ligne('progres', 'Toutes les mesures', plan.mesures.slice(0, 4).map((m, i) => (i ? mini(m.nom) : m.nom)).join(', '), () => aller('mesures')),
      ligne('force', 'Force par exercice', !exos.length ? 'Après ta première séance' : recents ? `${pluriel(recents, 'record')} sur 30 jours` : pluriel(exos.length, 'exercice'), exos.length ? () => aller('force', {}) : null),
      (plan.figures || []).length ? ligne('figure', 'Figures', f ? (a.courante ? `${f.nom}, étape ${a.faites + 1} sur ${a.total}` : `${f.nom}, acquise`) : 'Aucune figure suivie', () => aller('figures')) : null,
      tests.length ? ligne('minuteur', 'Tests', `${passes} sur ${tests.length} passés`, () => aller('tests')) : null,
      ligne('erreur', 'Douleurs', douleurs ? `${pluriel(douleurs, 'douleur')} notée${douleurs > 1 ? 's' : ''} sur 7 jours` : 'Aucune sur 7 jours', () => aller('douleur')),
      ligne('aujourdhui', 'Séances faites', etat.journal.length ? `${etat.journal.length} depuis le début` : 'Aucune pour l’instant', () => aller('journal')))));
    return { titre: 'Progrès', contenu: blocs };
  }
  const exosFaits = () => [...new Set([...etat.journal].reverse().flatMap((e) => (e.series || []).map((s) => s.ex)))];
  function ecranForce({ id }) {
    const exo = id || exosFaits()[0], sec = enSecondes(exo), force = forceParDate(etat.journal, exo), rec = record(etat.journal, exo), dates = Object.keys(force).sort(), der = dates[dates.length - 1];
    return { titre: 'Force par exercice', contenu: [
      bloc(liste(ligne('', nomExo(exo).nom, 'Changer d’exercice', () => aller('forceChoix')))),
      der ? bloc(el('p', { class: 'libelle', text: 'Force maximale estimée' }), entre(cle(fr(force[der]), 'kg'), rec.date === der && dates.length > 1 ? pastille('record', 'record', 'Record') : null),
        rec.date !== der ? note(`Record : ${unite(rec.kg, 'kg')}, le ${dateCourte(rec.date)}.`) : null, dates.length > 1 ? courbe(force, null, false, `Force maximale estimée, ${nomExo(exo).nom}`) : note('La courbe apparaît à la deuxième séance.')) : null,
      bloc(titre('Dernières séances'), liste(...etat.journal.filter((e) => (e.series || []).some((s) => s.ex === exo)).slice(-10).reverse().map((e) => ligne('', dateCourte(e.date), perfs(e.series.filter((q) => q.ex === exo), sec)))))] };
  }
  const ecranForceChoix = () => ({ titre: 'Choisir un exercice', contenu: [bloc(liste(...exosFaits().map((id) => ligne('force', nomExo(id).nom, '', () => { pile[pile.length - 2].p = { id }; revenir(); }))))] });

  let douleur = null; // saisie en cours : {zone, intensite, note}
  function ecranDouleur() {
    douleur = douleur || {};
    const enSeance = pile.some((r) => r.vue === 'bilan'), passees = etat.douleurs.slice(-20).reverse();
    return { titre: 'Signaler une douleur', seance: enSeance, contenu: [
      bloc(liste(ligne('', 'Où ?', douleur.zone || 'Choisir la zone', () => aller('zones')))),
      bloc(val('Intensité'), echelle('Intensité, de 1 à 10', douleur.intensite, (n) => { douleur.intensite = n; }), el('p', { class: 'note', text: '1 : à peine sensible. 10 : insupportable.' })),
      saisieTexte('Pendant quel mouvement ?', 'Descente du squat', douleur.note, (v) => { douleur.note = v; }),
      passees.length ? bloc(titre('Déjà notées'), liste(...passees.map((q) => ligne('', dateCourte(q.date), q.zone + (q.note ? `, ${mini(q.note)}` : ''), null, val(`${q.intensite} sur 10`))))) : null,
    ], barre: [bouton('Enregistrer la douleur', enSeance ? 'effort' : '', 'coche', () => {
      if (!douleur.zone) { message('Choisis d’abord la zone.', 'alerte'); return; }
      if (!douleur.intensite) { message('Choisis une intensité de 1 à 10.', 'alerte'); return; }
      const q = douleur;
      douleur = null;
      agir('Douleur enregistrée', () => { etat.douleurs.push({ date: auj(), zone: q.zone, intensite: q.intensite, note: (q.note || '').slice(0, 300) }); }, revenir);
    })] };
  }
  const ecranZones = () => ({ titre: 'Où as-tu mal ?', seance: pile.some((r) => r.vue === 'bilan'), contenu: [bloc(liste(...ZONES.map((z) => ligne('', z, '', () => { douleur = Object.assign({}, douleur, { zone: z }); revenir(); }, douleur && douleur.zone === z ? mot('coche', 'Choisi', 'lien') : null))))] });

  const atteint = (t, v) => t.cible !== undefined && (t.sens === 'bas' ? v <= t.cible : v >= t.cible);
  const texteCible = (t) => (t.cible === undefined ? 'Pas de cible' : `Cible : ${t.sens === 'bas' ? `${unite(t.cible, t.unite, 2)} ou moins` : unite(t.cible, t.unite, 2)}`);
  function ecranTests() {
    return { titre: 'Tests', contenu: [corps('Touche un test pour noter un résultat.'), bloc(liste(...(plan.tests || []).map((t) => {
      const der = etat.tests.filter((q) => q.id === t.id).pop();
      return ligne('', t.nom, texteCible(t) + (der && atteint(t, der.val) ? `, dernier : ${unite(der.val, t.unite, 2)}` : ''), () => aller('test', { id: t.id }), !der ? mot('avenir', 'À passer', 'second') : atteint(t, der.val) ? mot('fait', 'Atteint', 'reussi') : val(unite(der.val, t.unite, 2)));
    })))] };
  }
  function ecranTest({ id }) {
    const t = plan.tests.find((q) => q.id === id), passes = etat.tests.filter((q) => q.id === id).reverse(), r = reglage('Résultat' + (t.unite ? ` en ${t.unite}` : ''), passes.length ? passes[0].val : undefined, { pas: t.pas || ({ kg: 2.5, min: 0.5, s: 0.1, m: 0.05 })[t.unite] || 1, effort: true });
    return { titre: t.nom, contenu: [bloc(r, note(point(texteCible(t)))), passes.length ? bloc(titre('Résultats passés'), liste(...passes.slice(0, 12).map((q) => ligne('', dateCourte(q.date), '', null, val(unite(q.val, t.unite, 2)))))) : null],
      barre: [bouton('Enregistrer le résultat', '', 'coche', () => { const v = r.lire(0.01, 100000, 'Saisis un nombre plus grand que zéro.'); if (v !== null) agir('Résultat enregistré', () => { etat.tests.push({ date: auj(), id, val: v }); }, revenir); })] };
  }

  function detailSeance(e) {
    const a = (plan.activites || []).find((q) => q.id === e.activite), ch = Object.entries(e.champs || {}).map(([k, v]) => { const f = a && a.champs.find((q) => q.id === k); return unite(v, f ? f.unite : ''); });
    return e.total ? [`${e.faits} sur ${e.total}`, []] : ch.length ? [ch[0], ch.slice(1)] : [e.series ? pluriel(e.series.length, 'série') : '', []];
  }
  let journalLong = false;
  function ecranJournal() {
    const tout = [...etat.journal].reverse(), vus = journalLong ? tout : tout.slice(0, 30);
    if (!tout.length) return { titre: 'Séances faites', contenu: [bloc(titre('Aucune séance'), corps('Tes séances s’affichent ici dès la première.'))] };
    return { titre: 'Séances faites', contenu: [bloc(liste(...vus.map((e) => { const [droite, reste] = detailSeance(e); return ligne('', maj(nomJour(e.date)), [e.nom].concat(reste, e.effort ? `effort ${e.effort}` : [], e.note ? `« ${e.note} »` : []).join(', '), null, droite ? val(droite) : null); }))),
      vus.length < tout.length ? bouton('Voir les plus anciennes', 'discret', null, () => { journalLong = true; afficher(); }) : null] };
  }

  // ----- Figures : des objectifs atteints étape par étape -----
  const figuresSuivies = () => (etat.figuresActives || plan.figures_actives || []).filter((id) => (plan.figures || []).some((f) => f.id === id));
  const famille = (f) => f.famille || 'Autres', avance = (f) => etatFigure(f, (etat.figures[f.id] || {}).etape);
  const ligneFigure = (f) => { const a = avance(f); return ligne('', f.nom, `${a.faites} sur ${pluriel(a.total, 'étape')}`, () => aller('figure', { id: f.id }), !a.courante ? mot('fait', 'Acquise', 'reussi') : figuresSuivies().includes(f.id) ? mot('encours', 'Suivie', 'lien') : null); };
  function ecranFigures() {
    const suivies = figuresSuivies().map((id) => plan.figures.find((f) => f.id === id));
    return { titre: 'Figures', contenu: [
      ...(suivies.length ? suivies.map((f, i) => { const a = avance(f); return bloc(pastille(a.courante ? 'encours' : 'reussi', a.courante ? 'encours' : 'fait', a.courante ? 'En cours' : 'Acquise'), titre(f.nom), progression('Étapes validées', `${a.faites} sur ${a.total}`, a.faites / a.total), bouton(a.courante ? 'Voir l’étape à valider' : 'Voir la figure', i ? 'second' : '', null, () => aller('figure', { id: f.id }))); })
        : [bloc(titre('Aucune figure suivie'), corps('Choisis-en une ou deux à la fois dans la liste.'))]),
      titre('Toutes les figures'),
      bloc(liste(...[...new Set(plan.figures.map(famille))].map((n) => { const fs = plan.figures.filter((f) => famille(f) === n); return ligne('', n, fs.map((f, i) => (i ? mini(f.nom) : f.nom)).join(', '), () => (fs.length === 1 ? aller('figure', { id: fs[0].id }) : aller('famille', { n }))); }))) ] };
  }
  const ecranFamille = ({ n }) => ({ titre: n, contenu: [bloc(liste(...plan.figures.filter((f) => famille(f) === n).map(ligneFigure)))] });
  function ecranFigure({ id }) {
    const f = plan.figures.find((q) => q.id === id), a = avance(f), suivies = figuresSuivies(), suivie = suivies.includes(id);
    const suivre = (oui) => agir(oui ? 'Figure suivie' : 'Figure retirée du suivi', () => { etat.figuresActives = oui ? suivies.concat(id) : suivies.filter((q) => q !== id); });
    return { titre: f.nom, contenu: [
      f.attente ? bloc(pastille('attention', 'attention', 'À lire avant'), corps(f.attente)) : null,
      bloc(note(a.courante ? `Étape ${a.faites + 1} sur ${a.total}` : `Figure acquise, ${a.total} étapes validées`), el('ol', { class: 'c-pile' }, ...f.etapes.map((e, i) => (i === a.faites
        ? el('li', { class: 'c-maintenant' }, el('span', { class: 'titre-bloc', text: e.nom }), corps(`À réussir : ${point(e.critere)}`), bouton('Valider l’étape', suivie ? '' : 'second', 'coche', () => agir('Étape validée', () => { const s = etat.figures[id] = etat.figures[id] || { etape: 0, dates: [] }; s.etape = a.faites + 1; s.dates.push(auj()); })))
        : el('li', {}, ligne('', e.nom, e.critere, null, i < a.faites ? mot('fait', 'Validée', 'reussi') : mot('avenir', 'À venir', 'second'))))))),
      a.faites || suivie ? bloc(liste(a.faites ? ligne('annuler', 'Annuler la dernière étape', '', () => agir('Étape annulée', () => { etat.figures[id].etape = a.faites - 1; })) : null,
        suivie ? ligne('effacer', 'Ne plus suivre cette figure', 'Les étapes validées sont gardées', () => suivre(false)) : null)) : null,
    ], barre: suivie ? [] : [bouton('Suivre cette figure', '', 'ajouter', () => suivre(true))] };
  }

  // ----- Réglages -----
  const derniereSemaine = () => Math.max(0, ...(plan.programme || []).map((b) => b.semaines[1]));
  function ecranReglages() {
    const sem = plan ? semaineDe(prog(), auj()) : 0;
    return { titre: 'Réglages', contenu: [
      bloc(titre('Programme'), liste(
        ligne('aujourdhui', 'Plan', plan ? `${plan.nom}${sem ? `, semaine ${sem} sur ${derniereSemaine()}` : ''}` : 'Aucun plan chargé', () => aller('plan')),
        plan ? ligne('annuler', 'Reprendre après un arrêt', 'Revenir une ou plusieurs semaines en arrière', () => aller('reprise')) : null)),
      bloc(titre('Mes données'), liste(
        ligne('lienexterne', 'Envoyer à Claude', 'Copie tes données pour les coller', () => aller('donnees')),
        ligne('info', 'Sauvegarder ou restaurer', etat.sauvegarde ? `Dernière sauvegarde ${ilYA(etat.sauvegarde)}` : 'Aucune sauvegarde pour l’instant', () => aller('sauvegarde')))),
      bloc(titre('Repas'), liste(ligne('micro', 'Dictée et calcul', branche() ? 'Branché à ton script Google' : 'Pas encore branché', () => aller('dictee')))),
      note('Cap 68, version 3')] };
  }
  function ecranPlan() {
    const texte = saisieTexte('Nouveau plan', 'Colle le texte entier', '', null, true), sem = plan ? semaineDe(prog(), auj()) : 0, total = plan ? derniereSemaine() : 0, passees = Math.min(Math.max(sem - 1, 0), total);
    return { titre: 'Plan', contenu: [
      plan ? bloc(titre(plan.nom), corps(sem ? `Semaine ${Math.min(sem, total)} sur ${total}. Commencé le ${dateCourte(prog().debut)}.` : `Il commence le ${nomJour(prog().debut)}.`), total ? progression('Semaines passées', `${passees} sur ${total}`, passees / total) : null) : null,
      bloc(titre(plan ? 'Changer de plan' : 'Charger un plan'), corps('Colle ici le plan reçu de Claude. Tes données sont gardées.'), texte, bouton('Importer ce plan', 'second', null, () => {
        let p; try { p = JSON.parse(texte.saisie.value); } catch (e) { message('Ce texte n’est pas un plan. Copie-le en entier.', 'alerte'); return; }
        const err = validerPlan(p);
        if (err.length) { message('Plan refusé : ' + err[0], 'alerte'); return; }
        try { localStorage.setItem(CLE_PLAN, JSON.stringify(p)); } catch (e) { message('Le plan n’a pas pu être enregistré.', 'alerte'); return; }
        plan = p; etat.enCours = null;
        enregistrer(); message(`Plan importé : ${p.nom}`); racine('jour');
      }))] };
  }
  // Répéter un palier, ou reprendre plus tôt dans le programme après un arrêt.
  function ecranReprise() {
    const sem = semaineDe(prog(), auj());
    const bouger = (n) => agir(`Tu es en semaine ${sem - n}`, () => { etat.decalage = (etat.decalage || 0) + n; etat.reports = {}; });
    const boutons = [sem > 1 ? bouton('Reculer d’une semaine', 'second', null, () => bouger(1)) : null, sem > 2 ? bouton('Revenir à la semaine 1', 'second', null, () => bouger(sem - 1)) : null, sem && etat.decalage > 0 ? bouton('Avancer d’une semaine', 'discret', null, () => bouger(-1)) : null].filter(Boolean);
    return { titre: 'Reprendre', contenu: [bloc(titre(sem ? `Tu es en semaine ${sem}` : 'Le programme n’a pas commencé'), plan.reprise ? corps(plan.reprise) : null, sem === 1 && !boutons.length ? corps('Tu es déjà au début : rien à reculer.') : null), boutons.length ? bloc(el('div', { class: 'c-pile' }, ...boutons)) : null] };
  }
  const exporter = () => JSON.stringify({ app: 'suivi', plan: plan ? plan.nom : null, etat });
  const sauve = () => { etat.sauvegarde = auj(); enregistrer(); };
  const ecranDonnees = () => ({ titre: 'Envoyer à Claude', contenu: [bloc(corps('Copie tout, puis colle dans la conversation.'), bouton('Copier mes données', '', null, async () => {
    try { await navigator.clipboard.writeText(exporter()); sauve(); message('Données copiées'); } catch (e) { message('Le téléphone a refusé la copie. Télécharge plutôt une sauvegarde.', 'alerte'); }
  })), bloc(liste(ligne('info', 'Sauvegarder ou restaurer', '', () => aller('sauvegarde'))))] });
  function ecranSauvegarde() {
    const texte = saisieTexte('Sauvegarde à restaurer', 'Colle une sauvegarde', '', null, true);
    return { titre: 'Sauvegarde', contenu: [
      bloc(titre('Sauvegarder'), corps(etat.sauvegarde ? `Dernière sauvegarde ${ilYA(etat.sauvegarde)}.` : 'Tes données ne sont que sur ce téléphone.'), bouton('Télécharger une sauvegarde', '', null, () => {
        const url = URL.createObjectURL(new Blob([exporter()], { type: 'application/json' }));
        el('a', { href: url, download: `cap-68-${auj()}.json` }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        sauve(); message('Sauvegarde téléchargée'); afficher();
      })),
      bloc(titre('Restaurer'), corps('Remplace tout ce qui est sur ce téléphone.'), texte, danger('Remplacer mes données', 'Oui, tout remplacer', () => {
        let s; try { s = JSON.parse(texte.saisie.value); } catch (e) { message('Ce texte n’est pas une sauvegarde. Copie-le en entier.', 'alerte'); return; }
        const donnees = s && s.etat ? s.etat : s;
        if (!donnees || typeof donnees !== 'object' || (!donnees.v && !donnees.pesees)) { message('Ce texte n’est pas une sauvegarde de Cap 68.', 'alerte'); return; }
        agir('Sauvegarde restaurée', () => { etat = migrer(donnees); }, () => racine('jour'));
      }))] };
  }

  const ECRANS = { jour: ecranJour, semaine: ecranSemaine, seances: ecranSeances, noter: ecranNoter, mesures: ecranMesures, mesure: ecranMesure,
    repas: ecranRepas, repasEnvoi: ecranRepasEnvoi, repasDetail: ecranRepasDetail, repasLigne: ecranRepasLigne, repasSemaine: ecranRepasSemaine, dictee: ecranDictee,
    apercu: ecranApercu, serie: ecranSerie, remplacer: ecranRemplacer, consigne: ecranConsigne, faire: ecranFaire, bilan: ecranBilan,
    exercices: ecranExercices, muscles: ecranMuscles, fiche: ecranFiche,
    progres: ecranProgres, force: ecranForce, forceChoix: ecranForceChoix, douleur: ecranDouleur, zones: ecranZones, tests: ecranTests, test: ecranTest, journal: ecranJournal,
    figures: ecranFigures, famille: ecranFamille, figure: ecranFigure,
    reglages: ecranReglages, plan: ecranPlan, reprise: ecranReprise, donnees: ecranDonnees, sauvegarde: ecranSauvegarde };

  // Une app laissée ouverte la veille se remet au bon jour quand on y revient.
  let jourAffiche = auj();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && auj() !== jourAffiche) { jourAffiche = auj(); if (!enSaisie()) afficher(); } });
  afficher();
  chargerPlan().then((nouveau) => { if (nouveau && !etat.enCours) afficher(); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
