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

function conseil(objectif, r, date) {
  const regle = objectif.rythme;
  if (!regle) return '';
  if (r === null) return 'Le rythme se calcule après trois semaines de mesures' + (regle.mesures_min ? `, avec au moins ${regle.mesures_min} mesures par semaine.` : '.');
  if (regle.max !== undefined && r > regle.max) return regle.trop_rapide || 'Rythme plus rapide que prévu.';
  const sansMin = (regle.mois_sans_minimum || []).includes(+date.slice(5, 7));
  if (regle.min !== undefined && r < regle.min && !sansMin) return regle.trop_lent || 'Rythme plus lent que prévu.';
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
function etatVide() { return { v: 2, mesures: {}, journal: [], douleurs: [], tests: [], reports: {}, noms: {}, figures: {}, figuresActives: null, repas: [], enCours: null, decalage: 0, maj: null }; }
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

if (typeof module !== 'undefined') module.exports = { messageRepas, lireRepas, totalRepas, decaler, seancesFaites, jour, iso, interpole, semaineDe, prevu, moyenne7, rythme, conseil, dernierePerf, fourchette, chargeConseillee, unRM, forceParDate, record, effectif, prochainJourLibre, chercher, etatFigure, validerPlan, migrer, etatVide };

// ---------- Interface ----------
if (typeof document !== 'undefined') (async function () {
  const CLE = 'suivi2027', CLE_PLAN = 'suivi2027:plan';
  const JOURS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
  const ZONES = ['Cou', 'Épaule gauche', 'Épaule droite', 'Coude', 'Poignet', 'Haut du dos', 'Bas du dos', 'Hanche', 'Genou gauche', 'Genou droit', 'Cheville', 'Pied', 'Autre'];
  const $ = (id) => document.getElementById(id);
  const fr = (n, d = 1) => Number(n).toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: d });
  const auj = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const dateCourte = (d) => new Date(jour(d) * 86400000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const nombre = (texte, min, max) => { const v = parseFloat(String(texte).replace(',', '.')); return Number.isFinite(v) && v >= min && v <= max ? Math.round(v * 100) / 100 : null; };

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
    for (const c of enfants.flat()) if (c) e.append(c);
    return e;
  }
  const carte = (...enfants) => el('div', { class: 'carte' }, ...enfants);
  const champ = (libelle, input) => el('label', {}, libelle, input);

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

  let vue = 'jour', mesureSuivie = null, exoSuivi = null, minuteur = null;

  // Bibliothèque d'exercices : des fiches libres chargées depuis leur source, puis gardées sur le téléphone.
  const CLE_BIBLIO = 'suivi2027:biblio';
  const BIBLIO = { base: 'https://raw.githubusercontent.com/hasaneyldrm/exercises-dataset/main/data/', lien: 'https://github.com/hasaneyldrm/exercises-dataset',
    credit: 'Fiches d’exercices © MoveKit (movekit.com), licence CC BY 4.0. Contenu réduit et remis en forme.' };
  let biblio = null, biblioEtat = '', recherche = '', muscleChoisi = '', fiche = null;
  async function chargerBiblio() {
    biblioEtat = 'charge';
    try {
      const [liste, fr] = await Promise.all(['exercises.json', 'i18n/fr.json'].map(async (f) => (await fetch(BIBLIO.base + f)).json()));
      const liste2 = (t) => (Array.isArray(t) ? t : []);
      biblio = liste.map((e) => {
        const t = fr.exercises[e.slug] || {};
        return { id: e.slug, nom: t.name || e.name, alias: liste2(t.aliases), desc: t.description || '', etapes: liste2(t.instructions),
          muscles: liste2(e.primaryMuscles).map((m) => fr.muscles[m] || m), materiel: liste2(e.equipment).map((m) => fr.equipment[m] || m), url: e.url };
      }).sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
      biblioEtat = '';
      try { localStorage.setItem(CLE_BIBLIO, JSON.stringify(biblio)); } catch (e) { /* pas assez de place : on rechargera la prochaine fois */ }
    } catch (e) { biblioEtat = 'erreur'; }
    if (vue === 'biblio') afficher();
  }

  function enregistrer() {
    etat.maj = new Date().toISOString();
    try { localStorage.setItem(CLE, JSON.stringify(etat)); return true; } catch (e) { message('L’enregistrement sur le téléphone a échoué.', true); return false; }
  }
  function message(texte, erreur) {
    const m = $('message');
    m.textContent = texte;
    m.className = erreur ? 'message erreur' : 'message';
    m.hidden = false;
    clearTimeout(message.t);
    message.t = setTimeout(() => { m.hidden = true; }, 4500);
  }
  function aller(nom) { vue = nom; afficher(); $('vue').scrollTop = 0; }
  for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => aller(b.dataset.vue));

  function afficher() {
    for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-current', b.dataset.vue === vue ? 'page' : 'false');
    const v = $('vue');
    v.textContent = '';
    if (!plan) { v.append(el('h1', { text: document.title }), carte(el('p', { text: 'Aucun plan n’est chargé. Connecte-toi à Internet et rouvre l’app, ou importe un plan dans l’onglet Plus.' }))); if (vue === 'plus') v.append(...vuePlus()); return; }
    v.append(...({ jour: vueJour, seance: vueSeance, suivi: vueSuivi, plus: vuePlus, biblio: vueBiblio, figures: vueFigures, repas: vueRepas })[vue]());
  }

  const prog = () => decaler(plan, etat.decalage);
  const nomMesure = (id) => (plan.mesures.find((m) => m.id === id) || { nom: id, unite: '' });
  const nomJour = (d) => `${JOURS[jourSemaine(d)].toLowerCase()} ${dateCourte(d)}`;
  const point = (t) => (t.endsWith('.') ? t : t + '.');
  const nomExo = (id) => (plan.exercices || []).find((e) => e.id === id) || { nom: etat.noms[id] || id };
  // Exercices d'une séance de musculation : ceux du plan, puis ceux ajoutés depuis la bibliothèque.
  const emplacements = (c, s) => s.exercices.concat((c.valeurs.ajouts || []).map((id) => ({ id, series: 3, reps: '8 à 12' })));

  // ----- Aujourd'hui -----
  function vueJour() {
    const d = auj(), blocs = [el('h1', { text: document.title })];
    for (const o of plan.objectifs || []) {
      const m = nomMesure(o.mesure), valeurs = etat.mesures[o.mesure] || {};
      const moy = moyenne7(valeurs, d), cible = interpole(o.jalons, d);
      const r = rythme(valeurs, d, o.jalons, (o.rythme || {}).mesures_min);
      blocs.push(carte(
        el('div', { class: 'chiffres' },
          el('div', {}, el('span', { text: `${m.nom}, moyenne sur 7 jours` }), el('strong', { text: moy === null ? '–' : `${fr(moy)} ${m.unite}` })),
          el('div', {}, el('span', { text: 'Repère du plan' }), el('strong', { text: `${fr(cible)} ${m.unite}` }))),
        el('p', { class: 'discret espace', text: (r === null ? '' : `Sur 3 semaines : ${fr(r, 2)} ${m.unite} par semaine. `) + conseil(o, r, d) })));
    }
    const quotidiennes = plan.mesures.filter((m) => m.quotidien);
    if (quotidiennes.length) blocs.push(carte(el('h2', { text: 'Mesures du jour' }), ...quotidiennes.map((m) => formulaireMesure(m))));

    blocs.push(carteRepasDuJour());

    const p = effectif(prog(), etat.reports, d), sem = semaineDe(prog(), d), fait = etat.journal.filter((e) => e.date === d);
    const c = carte(el('p', { class: 'discret', text: JOURS[new Date().getDay()] + (sem ? `, semaine ${sem}` : '') }));
    if (p && p.avant) c.append(el('h2', { text: `Le programme commence le ${dateCourte(prog().debut)}` }));
    else if (p && p.fin) c.append(el('h2', { text: 'Le programme est terminé' }), el('p', { text: 'Demande la suite à Claude, puis importe le nouveau plan dans l’onglet Plus.' }));
    else if (!p) c.append(el('h2', { text: 'Repos' }), el('p', { text: plan.repos || '' }));
    else if (p.reporteAu) c.append(el('h2', { text: 'Repos' }), el('p', { text: point(`Séance reportée à ${nomJour(p.reporteAu)}`) }),
      el('button', { class: 'large secondaire', type: 'button', text: 'Annuler le report', onclick: () => { delete etat.reports[d]; enregistrer(); afficher(); } }));
    else c.append(el('h2', { text: p.seance.nom + (p.option ? ' (en option)' : '') }), el('p', { text: p.seance.consigne || '' }),
      el('button', { class: 'large', type: 'button', text: etat.enCours ? 'Reprendre la séance' : 'Commencer la séance', onclick: () => { if (!etat.enCours) demarrer(p.id); aller('seance'); } }));
    if (p && p.reportDe) c.append(el('p', { class: 'discret', text: point(`Séance reportée de ${nomJour(p.reportDe)}`) }));
    const libre = p && p.id && !p.option && !p.reportDe && !fait.length && !etat.enCours ? prochainJourLibre(prog(), etat.reports, d) : null;
    if (libre) c.append(el('button', { class: 'large secondaire', type: 'button', text: `Reporter à ${nomJour(libre)}`, onclick: () => { etat.reports[d] = libre; enregistrer(); message(point(`Séance reportée à ${nomJour(libre)}`)); afficher(); } }));
    if (fait.length) c.append(el('p', { class: 'pastille bien espace', text: `Fait aujourd’hui : ${fait.map((e) => e.nom).join(', ')}` }));
    if (sem) {
      const lundi = jour(d) - ((jourSemaine(d) + 6) % 7);
      let prevues = 0, faites = 0;
      for (let i = 0; i < 7; i++) { const k = iso(lundi + i), q = effectif(prog(), etat.reports, k); if (q && q.id && !q.option) prevues++; faites += seancesFaites(plan, etat.journal, k, k); }
      c.append(el('p', { class: 'discret espace', text: `Cette semaine : ${faites} séance${faites > 1 ? 's' : ''} faite${faites > 1 ? 's' : ''} sur ${prevues} prévue${prevues > 1 ? 's' : ''}.` }));
    }
    for (const b of plan.objectifs_seances || []) {
      if (sem < b.semaines[0] || sem > b.semaines[1]) continue;
      const n = seancesFaites(plan, etat.journal, iso(jour(plan.debut) + 7 * (b.semaines[0] - 1)), d);
      c.append(el('p', { text: `Semaines ${b.semaines[0]} à ${b.semaines[1]} : ${n} séance${n > 1 ? 's' : ''} faite${n > 1 ? 's' : ''}, objectif ${b.cible}.` }));
    }
    blocs.splice(1, 0, c);
    return blocs;
  }

  function formulaireMesure(m, apres) {
    const d = auj(), actuel = (etat.mesures[m.id] || {})[d];
    const input = el('input', { id: 'mesure-' + m.id, inputmode: 'decimal', autocomplete: 'off', value: actuel === undefined ? '' : String(actuel).replace('.', ',') });
    return el('form', { onsubmit: (e) => {
      e.preventDefault();
      const v = nombre(input.value, 0, 100000);
      if (v === null) { message(`Saisis un nombre pour ${m.nom.toLowerCase()}.`, true); return; }
      (etat.mesures[m.id] = etat.mesures[m.id] || {})[d] = v;
      if (enregistrer()) message(`${m.nom} enregistré.`);
      if (apres) apres(); else afficher();
    } }, champ(`${m.nom}${m.unite ? ' en ' + m.unite : ''}`, input), el('button', { type: 'submit', text: 'Enregistrer' }));
  }

  // ----- Séance -----
  function demarrer(id) { etat.enCours = { id, date: auj(), valeurs: {} }; enregistrer(); }
  function saisie(cle, props) {
    const c = etat.enCours;
    return el('input', Object.assign({ id: 'c-' + cle, autocomplete: 'off', value: c.valeurs[cle] === undefined ? '' : c.valeurs[cle], oninput: (e) => { c.valeurs[cle] = e.target.value; enregistrer(); } }, props));
  }
  function lancerRepos(secondes, sortie) {
    clearInterval(minuteur);
    let reste = secondes;
    const tic = () => {
      sortie.textContent = reste > 0 ? `Repos : ${reste} s` : 'Repos terminé';
      if (reste <= 0) { clearInterval(minuteur); if (navigator.vibrate) navigator.vibrate([200, 100, 200]); }
      reste--;
    };
    tic();
    minuteur = setInterval(tic, 1000);
  }

  function vueSeance() {
    const c = etat.enCours;
    if (!c || !plan.seances[c.id]) {
      const select = el('select', { id: 'choix-seance' }, ...Object.entries(plan.seances).map(([id, s]) => el('option', { value: id, text: s.nom + (s.type === 'musculation' ? ` (${s.exercices.length} exercices)` : '') })));
      const p = effectif(prog(), etat.reports, auj());
      if (p && p.id) select.value = p.id;
      return [el('h1', { text: 'Séance' }), carte(el('p', { class: 'discret', text: 'Aucune séance en cours. Choisis celle que tu veux faire.' }),
        el('form', { onsubmit: (e) => { e.preventDefault(); demarrer(select.value); afficher(); } }, champ('Séance', select), el('button', { type: 'submit', text: 'Commencer' })))];
    }
    const s = plan.seances[c.id], blocs = [el('h1', { text: s.nom })];
    if (s.consigne) blocs.push(carte(el('p', { text: s.consigne })));
    if (s.type === 'musculation') {
      const sortie = el('p', { class: 'minuteur', role: 'status', text: '' });
      blocs.push(sortie);
      for (const e of emplacements(c, s)) {
        // L'emplacement garde l'identifiant prévu (e.id) ; l'exercice réellement fait peut être un remplacement.
        const choix = [e.id].concat(nomExo(e.id).remplacements || []), fait = c.valeurs[`r-${e.id}`] || e.id;
        const x = nomExo(fait), avant = dernierePerf(etat.journal, fait, null), conseille = chargeConseillee(e, avant, x.pas);
        const lignes = [];
        const nb = Math.max(e.series, +(c.valeurs[`n-${e.id}`] || 0));
        for (let i = 0; i < nb; i++) {
          const kgDefaut = conseille ? conseille.kg : avant && avant.series[Math.min(i, avant.series.length - 1)].kg;
          if (c.valeurs[`${e.id}-${i}-kg`] === undefined && kgDefaut) c.valeurs[`${e.id}-${i}-kg`] = String(kgDefaut).replace('.', ',');
          lignes.push(el('div', { class: 'serie' }, el('span', { text: `Série ${i + 1}` }),
            saisie(`${e.id}-${i}-kg`, { inputmode: 'decimal', placeholder: 'kg', 'aria-label': `${x.nom}, série ${i + 1}, charge en kg` }),
            saisie(`${e.id}-${i}-reps`, { inputmode: 'numeric', placeholder: 'rép.', 'aria-label': `${x.nom}, série ${i + 1}, répétitions` })));
        }
        blocs.push(carte(el('h2', { text: x.nom }),
          el('p', { class: 'discret', text: `${e.series} série${e.series > 1 ? 's' : ''} de ${e.reps}.` + (x.consigne ? ' ' + x.consigne : '') }),
          el('p', { class: 'discret', text: avant ? `Dernière fois (${dateCourte(avant.date)}) : ${avant.series.map((q) => `${q.kg ? fr(q.kg) + ' kg × ' : ''}${q.reps}`).join(', ')}` : 'Première fois : commence léger.' }),
          conseille ? el('p', { class: 'pastille bien', text: `Aujourd’hui : ${fr(conseille.kg, 2)} kg. ${conseille.raison}` }) : null,
          ...lignes,
          el('div', { class: 'rangee' },
            choix.length > 1 ? el('button', { class: 'secondaire', type: 'button', text: 'Remplacer l’exercice', onclick: () => {
              c.valeurs[`r-${e.id}`] = choix[(choix.indexOf(fait) + 1) % choix.length];
              for (let i = 0; i < nb; i++) delete c.valeurs[`${e.id}-${i}-kg`];
              enregistrer(); afficher();
            } }) : null,
            el('button', { class: 'secondaire', type: 'button', text: 'Ajouter une série', onclick: () => { c.valeurs[`n-${e.id}`] = nb + 1; enregistrer(); afficher(); } }),
            el('button', { class: 'secondaire', type: 'button', text: `Repos ${s.repos || 90} s`, onclick: () => lancerRepos(s.repos || 90, sortie) }))));
      }
      blocs.push(el('button', { class: 'large secondaire', type: 'button', text: 'Ajouter un exercice de la bibliothèque', onclick: () => { fiche = null; aller('biblio'); } }));
    } else {
      const a = (plan.activites || []).find((q) => q.id === s.activite);
      blocs.push(s.type === 'routine' ? carte(...s.elements.map((e, i) => el('label', { class: 'coche' },
        el('input', { type: 'checkbox', id: `c-e-${i}`, checked: !!c.valeurs[`e-${i}`], onchange: (ev) => { c.valeurs[`e-${i}`] = ev.target.checked; enregistrer(); } }),
        el('span', {}, el('strong', { text: e.nom }), e.dose ? ` ${e.dose}` : '')))) : carte(el('h2', { text: a.nom }), el('div', { class: 'grille' }, ...a.champs.map((f) => champ(`${f.nom}${f.unite ? ' en ' + f.unite : ''}`, saisie('f-' + f.id, { inputmode: 'decimal' }))))));
    }
    blocs.push(carte(el('h2', { text: 'Bilan' }),
      el('div', { class: 'grille' },
        champ('Effort ressenti, de 1 à 10', saisie('effort', { inputmode: 'numeric' })),
        champ('Note libre', saisie('note', {}))),
      el('button', { class: 'large', type: 'button', text: 'Terminer et enregistrer', onclick: terminer }),
      el('button', { class: 'large secondaire', type: 'button', text: 'Abandonner cette séance', onclick: (ev) => {
        if (ev.target.dataset.sur) { etat.enCours = null; enregistrer(); clearInterval(minuteur); aller('jour'); }
        else { ev.target.dataset.sur = '1'; ev.target.textContent = 'Appuie encore pour confirmer l’abandon'; }
      } })));
    return blocs;
  }

  function terminer() {
    const c = etat.enCours, s = plan.seances[c.id];
    const entree = { date: c.date, seance: c.id, nom: s.nom, type: s.type };
    if (s.type === 'musculation') {
      entree.series = [];
      for (const e of emplacements(c, s)) {
        const nb = Math.max(e.series, +(c.valeurs[`n-${e.id}`] || 0));
        for (let i = 0; i < nb; i++) {
          const reps = nombre(c.valeurs[`${e.id}-${i}-reps`], 1, 10000), kg = nombre(c.valeurs[`${e.id}-${i}-kg`], 0, 1000);
          if (reps !== null) entree.series.push({ ex: c.valeurs[`r-${e.id}`] || e.id, kg: kg || 0, reps });
        }
      }
      if (!entree.series.length) { message('Saisis au moins une série avec ses répétitions.', true); return; }
    } else {
      if (s.type === 'routine') {
        entree.total = s.elements.length;
        entree.faits = s.elements.filter((e, i) => c.valeurs[`e-${i}`]).length;
        if (!entree.faits) { message('Coche au moins un élément.', true); return; }
      }
      entree.activite = s.activite;
      entree.champs = {};
      for (const f of (plan.activites.find((q) => q.id === s.activite) || { champs: [] }).champs) { const v = nombre(c.valeurs['f-' + f.id], 0, 1000000); if (v !== null) entree.champs[f.id] = v; }
      if (s.type !== 'routine' && !Object.keys(entree.champs).length) { message('Saisis au moins une valeur, par exemple la durée.', true); return; }
    }
    const effort = nombre(c.valeurs.effort, 1, 10);
    if (effort !== null) entree.effort = effort;
    if (c.valeurs.note) entree.note = String(c.valeurs.note).slice(0, 300);
    const battus = [...new Set((entree.series || []).map((q) => q.ex))].filter((id) => {
      const ancien = record(etat.journal, id), nouveau = record([entree], id);
      return ancien && nouveau && nouveau.kg > ancien.kg;
    }).map((id) => nomExo(id).nom);
    etat.journal.push(entree);
    etat.journal.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    etat.enCours = null;
    clearInterval(minuteur);
    if (enregistrer()) message('Séance enregistrée.' + (battus.length ? ` Nouveau record : ${battus.join(', ')}.` : ''));
    aller('jour');
  }

  // ----- Suivi -----
  function courbe(valeurs, objectif, lisser) {
    const ns = 'http://www.w3.org/2000/svg', L = 340, H = 220, g = 36, dr = 10, ht = 12, bs = 24;
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${L} ${H}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Courbe des mesures');
    const dates = Object.keys(valeurs).sort();
    const jalons = objectif ? objectif.jalons : null;
    const tous = dates.map((d) => valeurs[d]).concat(jalons ? jalons.map((j) => j[1]) : [], objectif && objectif.zone ? objectif.zone : []);
    if (!tous.length) return el('p', { class: 'discret', text: 'Aucune mesure pour l’instant.' });
    let bas = Math.min(...tous), haut = Math.max(...tous);
    const marge = (haut - bas) * 0.1 || 1; bas -= marge; haut += marge;
    const d0 = jalons ? Math.min(jour(jalons[0][0]), jour(dates[0] || jalons[0][0])) : jour(dates[0]);
    const d1 = jalons ? jour(jalons[jalons.length - 1][0]) : Math.max(jour(dates[dates.length - 1]), d0 + 28);
    const x = (d) => g + Math.min(1, Math.max(0, (d - d0) / (d1 - d0))) * (L - g - dr), y = (v) => ht + (haut - v) / (haut - bas) * (H - ht - bs);
    const trace = (nom, attrs, texte) => { const e = document.createElementNS(ns, nom); for (const k in attrs) e.setAttribute(k, attrs[k]); if (texte !== undefined) e.textContent = texte; svg.appendChild(e); };
    if (objectif && objectif.zone) trace('rect', { x: g, y: y(objectif.zone[1]), width: L - g - dr, height: y(objectif.zone[0]) - y(objectif.zone[1]), class: 'zone' });
    for (let i = 0; i <= 4; i++) { const v = bas + (haut - bas) * i / 4; trace('line', { x1: g, x2: L - dr, y1: y(v), y2: y(v), class: 'grille-svg' }); trace('text', { x: g - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'axe' }, fr(v, haut - bas < 8 ? 1 : 0)); }
    trace('text', { x: g, y: H - 6, class: 'axe' }, dateCourte(iso(d0)));
    trace('text', { x: L - dr, y: H - 6, 'text-anchor': 'end', class: 'axe' }, dateCourte(iso(d1)));
    if (jalons) trace('polyline', { points: jalons.map(([d, v]) => `${x(jour(d)).toFixed(1)},${y(v).toFixed(1)}`).join(' '), class: 'trait-plan' });
    for (const d of dates) trace('circle', { cx: x(jour(d)), cy: y(valeurs[d]), r: 2.2, class: 'point' });
    if (dates.length) {
      const val = (d) => (lisser ? moyenne7(valeurs, d) : valeurs[d]);
      trace('polyline', { points: dates.map((d) => `${x(jour(d)).toFixed(1)},${y(val(d)).toFixed(1)}`).join(' '), class: 'trait-moyenne' });
      const der = dates[dates.length - 1];
      trace('circle', { cx: x(jour(der)), cy: y(val(der)), r: 4.5, class: 'dernier' });
    }
    return svg;
  }

  function vueSuivi() {
    const blocs = [el('h1', { text: 'Suivi' })];
    // Mesures
    if (!mesureSuivie || !plan.mesures.some((m) => m.id === mesureSuivie)) mesureSuivie = plan.mesures[0].id;
    const m = nomMesure(mesureSuivie), valeurs = etat.mesures[m.id] || {}, objectif = (plan.objectifs || []).find((o) => o.mesure === m.id);
    const choix = el('select', { id: 'choix-mesure', onchange: (e) => { mesureSuivie = e.target.value; afficher(); } }, ...plan.mesures.map((q) => el('option', { value: q.id, text: q.nom })));
    choix.value = m.id;
    const dernieres = Object.keys(valeurs).sort().reverse().slice(0, 6);
    blocs.push(carte(el('h2', { text: 'Mesures' }), champ('Mesure affichée', choix), courbe(valeurs, objectif, !!m.quotidien),
      objectif ? el('p', { class: 'legende', text: '━ tes mesures   ┄ le plan' + (objectif.zone ? `   ▒ zone visée, ${fr(objectif.zone[0])} à ${fr(objectif.zone[1])} ${m.unite}` : '') }) : null,
      formulaireMesure(m),
      el('ul', { class: 'liste' }, ...dernieres.map((d) => el('li', {}, el('span', { text: dateCourte(d) }), el('span', { text: `${fr(valeurs[d])} ${m.unite}` }))))));

    // Figures suivies
    if ((plan.figures || []).length) blocs.push(...figuresSuivies().map((id) => carteFigure(plan.figures.find((f) => f.id === id))),
      el('button', { class: 'large secondaire', type: 'button', text: 'Toutes les figures', onclick: () => aller('figures') }));

    // Progression par exercice
    const faits = [...new Set(etat.journal.flatMap((e) => (e.series || []).map((s) => s.ex)))];
    if (faits.length) {
      if (!exoSuivi || !faits.includes(exoSuivi)) exoSuivi = faits[0];
      const sel = el('select', { id: 'choix-exo', onchange: (e) => { exoSuivi = e.target.value; afficher(); } }, ...faits.map((id) => el('option', { value: id, text: nomExo(id).nom })));
      sel.value = exoSuivi;
      const lignes = etat.journal.filter((e) => (e.series || []).some((s) => s.ex === exoSuivi)).slice(-8).reverse().map((e) => {
        const s = e.series.filter((q) => q.ex === exoSuivi);
        return el('li', {}, el('span', { text: dateCourte(e.date) }), el('span', { text: s.map((q) => `${q.kg ? fr(q.kg) + ' kg × ' : ''}${q.reps}`).join(', ') }));
      });
      const force = forceParDate(etat.journal, exoSuivi), rec = record(etat.journal, exoSuivi);
      blocs.push(carte(el('h2', { text: 'Progression par exercice' }), champ('Exercice', sel),
        rec ? el('p', { text: point(`Force maximale estimée : record de ${fr(rec.kg)} kg le ${dateCourte(rec.date)}`) }) : null,
        Object.keys(force).length > 1 ? courbe(force, null, false) : null,
        el('ul', { class: 'liste' }, ...lignes)));
    }

    // Journal des séances
    const recentes = etat.journal.slice(-8).reverse();
    blocs.push(carte(el('h2', { text: 'Dernières séances' }), recentes.length ? el('ul', { class: 'liste' }, ...recentes.map((e) => {
      const detail = e.total ? `${e.faits}/${e.total} faits` : e.champs ? Object.entries(e.champs).map(([k, v]) => { const a = (plan.activites || []).find((q) => q.id === e.activite); const f = a && a.champs.find((q) => q.id === k); return `${fr(v)} ${f ? f.unite : ''}`.trim(); }).join(', ') : e.series ? `${e.series.length} séries` : '';
      return el('li', {}, el('span', { text: `${dateCourte(e.date)} · ${e.nom}` }), el('span', { text: detail + (e.effort ? ` · effort ${e.effort}` : '') }));
    })) : el('p', { class: 'discret', text: 'Aucune séance enregistrée.' })));

    // Douleurs et gênes
    const zone = el('select', { id: 'douleur-zone' }, ...ZONES.map((z) => el('option', { value: z, text: z })));
    const intensite = el('input', { id: 'douleur-intensite', inputmode: 'numeric', autocomplete: 'off' });
    const note = el('input', { id: 'douleur-note', autocomplete: 'off' });
    blocs.push(carte(el('h2', { text: 'Douleurs et gênes' }),
      el('form', { onsubmit: (e) => {
        e.preventDefault();
        const v = nombre(intensite.value, 0, 10);
        if (v === null) { message('Donne une intensité de 0 à 10.', true); return; }
        etat.douleurs.push({ date: auj(), zone: zone.value, intensite: v, note: note.value.slice(0, 300) });
        if (enregistrer()) message('Noté.');
        afficher();
      } }, champ('Zone', zone), champ('Intensité, de 0 à 10', intensite), champ('Contexte : exercice, mouvement…', note), el('button', { type: 'submit', text: 'Noter' })),
      el('ul', { class: 'liste' }, ...etat.douleurs.slice(-6).reverse().map((q) => el('li', {}, el('span', { text: `${dateCourte(q.date)} · ${q.zone}` }), el('span', { text: `${q.intensite}/10${q.note ? ' · ' + q.note : ''}` }))))));

    // Tests
    if ((plan.tests || []).length) blocs.push(carte(el('h2', { text: 'Tests' }), ...plan.tests.map((t) => {
      const passes = etat.tests.filter((q) => q.id === t.id), der = passes[passes.length - 1];
      const input = el('input', { id: 'test-' + t.id, inputmode: 'decimal', autocomplete: 'off' });
      return el('form', { class: 'test', onsubmit: (e) => {
        e.preventDefault();
        const v = nombre(input.value, 0, 100000);
        if (v === null) { message('Saisis un nombre.', true); return; }
        etat.tests.push({ date: auj(), id: t.id, val: v });
        if (enregistrer()) message('Test enregistré.');
        afficher();
      } }, champ(`${t.nom}${t.unite ? ' en ' + t.unite : ''}`, input), el('button', { type: 'submit', text: 'Enregistrer' }),
      el('p', { class: 'discret plein', text: (der ? point(`Dernier : ${fr(der.val, 2)} ${t.unite} le ${dateCourte(der.date)}`) : 'Pas encore passé.') + (t.cible !== undefined ? ` Cible : ${t.sens === 'bas' ? 'moins de ' : ''}${fr(t.cible, 2)} ${t.unite}` : '') }));
    })));
    return blocs;
  }

  // ----- Figures : des objectifs atteints étape par étape -----
  const figuresSuivies = () => (etat.figuresActives || plan.figures_actives || []).filter((id) => (plan.figures || []).some((f) => f.id === id));
  function carteFigure(f) {
    const a = etatFigure(f, (etat.figures[f.id] || {}).etape);
    return carte(el('h2', { text: f.nom }),
      el('p', { class: 'discret', text: a.courante ? `Étape ${a.faites + 1} sur ${a.total}` : `Figure acquise : ${a.total} étapes validées.` }),
      a.courante ? el('p', {}, el('strong', { text: a.courante.nom })) : null,
      a.courante ? el('p', { text: `Pour valider : ${a.courante.critere}` }) : null,
      f.attente ? el('p', { class: 'pastille retard', text: f.attente }) : null,
      a.courante ? el('button', { class: 'large secondaire', type: 'button', text: 'Étape validée', onclick: (ev) => {
        if (!ev.target.dataset.sur) { ev.target.dataset.sur = '1'; ev.target.textContent = 'Appuie encore pour confirmer'; return; }
        const s = etat.figures[f.id] = etat.figures[f.id] || { etape: 0, dates: [] };
        s.etape = a.faites + 1; s.dates.push(auj()); enregistrer(); message(`Étape validée : ${a.courante.nom}.`); afficher();
      } }) : null);
  }
  function vueFigures() {
    const suivies = figuresSuivies(), blocs = [el('h1', { text: 'Figures' }), el('p', { class: 'discret', text: 'Suis une ou deux figures à la fois. Les autres attendent ici.' })];
    for (const famille of [...new Set(plan.figures.map((f) => f.famille || 'Autres'))]) {
      blocs.push(carte(el('h2', { text: famille }), ...plan.figures.filter((f) => (f.famille || 'Autres') === famille).map((f) => {
        const a = etatFigure(f, (etat.figures[f.id] || {}).etape), suivie = suivies.includes(f.id);
        return el('details', {}, el('summary', { text: `${f.nom} · ${a.faites}/${a.total}${suivie ? ' · suivie' : ''}` }),
          f.attente ? el('p', { class: 'discret', text: f.attente }) : null,
          el('ol', { class: 'etapes' }, ...f.etapes.map((e, i) => el('li', { text: `${i < a.faites ? '✓ ' : ''}${e.nom} : ${e.critere}` }))),
          el('div', { class: 'rangee' },
            el('button', { class: 'secondaire', type: 'button', text: suivie ? 'Ne plus suivre' : 'Suivre cette figure', onclick: () => { etat.figuresActives = suivie ? suivies.filter((id) => id !== f.id) : suivies.concat(f.id); enregistrer(); afficher(); } }),
            a.faites ? el('button', { class: 'secondaire', type: 'button', text: 'Annuler la dernière étape', onclick: () => { etat.figures[f.id].etape = a.faites - 1; enregistrer(); afficher(); } }) : null));
      })));
    }
    blocs.push(el('button', { class: 'large secondaire', type: 'button', text: 'Retour au suivi', onclick: () => aller('suivi') }));
    return blocs;
  }

  // ----- Repas -----
  const cible = () => plan.nutrition || {};
  const resumeRepas = (t) => `${fr(t.kcal, 0)} kcal${cible().kcal ? ` sur ${fr(cible().kcal, 0)}` : ''}, ${fr(t.proteines, 0)} g de protéines${cible().proteines ? ` sur ${fr(cible().proteines, 0)}` : ''}`;
  function carteRepasDuJour() {
    const t = totalRepas(etat.repas, auj());
    return carte(el('h2', { text: 'Repas' }),
      el('p', { text: t.repas ? point(resumeRepas(t)) : 'Aucun repas noté aujourd’hui.' }),
      t.attente ? el('p', { class: 'pastille retard', text: `${t.attente} repas à chiffrer` }) : null,
      el('button', { class: 'large secondaire', type: 'button', text: 'Noter un repas', onclick: () => aller('repas') }));
  }
  function appliquerReponse(texte, defaut) {
    const r = lireRepas(texte);
    if (r.erreur) { message(r.erreur, true); return; }
    const repas = etat.repas.find((x) => x.id === r.id) || defaut;
    if (!repas) { message('Cette réponse ne correspond à aucun repas noté.', true); return; }
    repas.lignes = r.lignes; enregistrer(); message('Repas chiffré. Corrige une ligne si besoin.'); afficher();
  }
  function vueRepas() {
    const d = auj(), blocs = [el('h1', { text: 'Repas' })];
    const texte = el('textarea', { id: 'repas-texte', rows: 4, placeholder: 'Exemple : une demi-baguette, 100 g de pastrami, un yaourt' });
    blocs.push(carte(el('form', { onsubmit: (e) => {
      e.preventDefault();
      const t = texte.value.trim();
      if (!t) { message('Décris ton repas d’abord.', true); return; }
      etat.repas.push({ id: 'r' + Date.now().toString(36), date: d, texte: t.slice(0, 1000), lignes: null });
      enregistrer(); message('Repas noté.'); afficher();
    } }, el('label', { class: 'plein' }, 'Ce que tu as mangé. Le micro du clavier permet de le dicter.', texte),
      el('button', { class: 'large', type: 'submit', text: 'Noter ce repas' }))));

    const attente = etat.repas.filter((r) => !r.lignes);
    if (attente.length) {
      const reponse = el('textarea', { id: 'repas-reponse', rows: 3 });
      blocs.push(carte(el('h2', { text: 'Réponse de Claude' }),
        el('p', { class: 'discret', text: 'Envoie un repas à Claude avec son bouton, puis colle ici la ligne qu’il te renvoie.' }),
        el('label', {}, 'Réponse à coller', reponse),
        el('button', { class: 'large', type: 'button', text: 'Valider la réponse', onclick: () => appliquerReponse(reponse.value, attente.length === 1 ? attente[0] : null) })));
    }

    const duJour = etat.repas.filter((r) => r.date === d);
    const totalJour = el('p'), majJour = () => { totalJour.textContent = point(`Aujourd’hui : ${resumeRepas(totalRepas(etat.repas, d))}`); };
    if (duJour.length) { majJour(); blocs.push(totalJour); }
    for (const r of duJour.slice().reverse()) {
      const c = carte(el('p', { text: r.texte }));
      if (!r.lignes) c.append(el('p', { class: 'pastille retard', text: 'À chiffrer' }), el('div', { class: 'rangee' },
        el('button', { type: 'button', text: 'Envoyer à Claude', onclick: async () => {
          const m = messageRepas(r);
          try { if (navigator.share) await navigator.share({ text: m }); else { await navigator.clipboard.writeText(m); message('Demande copiée. Colle-la dans Claude.'); } }
          catch (e) { if (e.name !== 'AbortError') message('L’envoi a été refusé par le téléphone.', true); }
        } }),
        el('button', { class: 'secondaire', type: 'button', text: 'Chiffrer à la main', onclick: () => { r.lignes = [{ nom: 'Repas entier', quantite: '', kcal: 0, proteines: 0 }]; enregistrer(); afficher(); } })));
      else {
        const total = el('p', { class: 'discret' });
        const maj = () => { total.textContent = `Total : ${fr(r.lignes.reduce((s, l) => s + l.kcal, 0), 0)} kcal, ${fr(r.lignes.reduce((s, l) => s + l.proteines, 0), 0)} g de protéines`; };
        r.lignes.forEach((l, i) => {
          const saisie = (cle, max) => el('input', { id: `${r.id}-${cle}-${i}`, inputmode: 'numeric', autocomplete: 'off', value: String(l[cle]), oninput: (e) => { l[cle] = nombre(e.target.value, 0, max) || 0; enregistrer(); maj(); majJour(); } });
          c.append(el('p', { text: l.nom + (l.quantite ? `, ${l.quantite}` : '') }), el('div', { class: 'rangee' }, champ('kcal', saisie('kcal', 5000)), champ('Protéines en g', saisie('proteines', 500))));
        });
        maj(); c.append(total);
      }
      c.append(el('button', { class: 'secondaire', type: 'button', text: 'Supprimer ce repas', onclick: (ev) => {
        if (!ev.target.dataset.sur) { ev.target.dataset.sur = '1'; ev.target.textContent = 'Appuie encore pour confirmer'; return; }
        etat.repas = etat.repas.filter((x) => x !== r); enregistrer(); afficher();
      } }));
      blocs.push(c);
    }

    const jours = [];
    for (let i = 1; i <= 7; i++) { const k = iso(jour(d) - i), t = totalRepas(etat.repas, k); if (t.repas) jours.push(el('li', {}, el('span', { text: nomJour(k) }), el('span', { text: `${fr(t.kcal, 0)} kcal, ${fr(t.proteines, 0)} g` + (t.attente ? `, ${t.attente} à chiffrer` : '') }))); }
    if (jours.length) blocs.push(carte(el('h2', { text: 'Sept derniers jours' }), el('ul', { class: 'liste' }, ...jours)));
    blocs.push(el('button', { class: 'large secondaire', type: 'button', text: 'Retour à aujourd’hui', onclick: () => aller('jour') }));
    return blocs;
  }

  // ----- Bibliothèque d'exercices -----
  function vueBiblio() {
    if (!biblio) { try { biblio = JSON.parse(localStorage.getItem(CLE_BIBLIO) || 'null'); } catch (e) { biblio = null; } }
    const credit = el('p', { class: 'discret' }, BIBLIO.credit + ' ', el('a', { href: BIBLIO.lien, target: '_blank', rel: 'noopener', text: 'Source' }));
    if (!biblio) {
      if (!biblioEtat) chargerBiblio();
      return [el('h1', { text: 'Bibliothèque' }), carte(biblioEtat === 'erreur'
        ? [el('p', { text: 'La bibliothèque n’a pas pu être chargée. Vérifie ta connexion.' }), el('button', { class: 'large', type: 'button', text: 'Réessayer', onclick: () => { biblioEtat = ''; afficher(); } })]
        : el('p', { class: 'discret', text: 'Chargement de la bibliothèque…' }))];
    }
    const e = fiche && biblio.find((q) => q.id === fiche);
    if (e) {
      const c = etat.enCours, enMuscu = c && plan.seances[c.id] && plan.seances[c.id].type === 'musculation';
      return [el('h1', { text: e.nom }), carte(
        el('p', { class: 'discret', text: [e.muscles.join(', '), e.materiel.join(', ')].filter(Boolean).join(' · ') }),
        el('p', { text: e.desc }),
        el('ol', { class: 'etapes' }, ...e.etapes.map((t) => el('li', { text: t }))),
        /^https:\/\//.test(e.url || '') ? el('a', { class: 'bouton large', href: e.url, target: '_blank', rel: 'noopener', text: 'Voir l’animation' }) : null,
        enMuscu ? el('button', { class: 'large', type: 'button', text: 'Ajouter à ma séance', onclick: () => {
          const id = 'lib:' + e.id;
          if (!(c.valeurs.ajouts || []).includes(id) && !plan.seances[c.id].exercices.some((q) => q.id === id)) c.valeurs.ajouts = (c.valeurs.ajouts || []).concat(id);
          etat.noms[id] = e.nom; enregistrer(); message(`${e.nom} ajouté à la séance.`); aller('seance');
        } }) : el('p', { class: 'discret', text: 'Commence une séance de musculation pour pouvoir y ajouter cet exercice.' }),
        el('button', { class: 'large secondaire', type: 'button', text: 'Retour à la liste', onclick: () => { fiche = null; afficher(); } })), credit];
    }
    const muscles = [...new Set(biblio.flatMap((q) => q.muscles))].sort((a, b) => a.localeCompare(b, 'fr'));
    const resultats = el('div', { class: 'resultats' });
    const remplir = () => {
      const trouves = chercher(biblio, recherche, muscleChoisi, 40);
      resultats.textContent = '';
      resultats.append(el('p', { class: 'discret', text: trouves.length === 40 ? 'Les 40 premiers résultats. Précise ta recherche pour en voir d’autres.' : `${trouves.length} exercice${trouves.length > 1 ? 's' : ''}.` }),
        ...trouves.map((q) => el('button', { class: 'secondaire resultat', type: 'button', onclick: () => { fiche = q.id; afficher(); $('vue').scrollTop = 0; } },
          el('strong', { text: q.nom }), el('span', { class: 'discret', text: q.muscles.join(', ') }))));
    };
    const select = el('select', { id: 'biblio-muscle', onchange: (ev) => { muscleChoisi = ev.target.value; remplir(); } }, el('option', { value: '', text: 'Tous les muscles' }), ...muscles.map((m) => el('option', { value: m, text: m })));
    select.value = muscleChoisi;
    remplir();
    return [el('h1', { text: 'Bibliothèque' }), carte(el('div', { class: 'grille' },
      champ('Chercher un exercice', el('input', { id: 'biblio-recherche', type: 'search', autocomplete: 'off', value: recherche, oninput: (ev) => { recherche = ev.target.value; remplir(); } })),
      champ('Muscle', select)), el('p', { class: 'discret', text: `${biblio.length} exercices avec leur fiche en français.` }), resultats), credit];
  }

  // ----- Plus : plan et données -----
  // Répéter un palier, ou reprendre plus tôt dans le programme après un arrêt.
  function carteReprise() {
    const sem = semaineDe(prog(), auj());
    const bouger = (n) => { etat.decalage = (etat.decalage || 0) + n; etat.reports = {}; enregistrer(); message(`Tu es maintenant en semaine ${semaineDe(prog(), auj())}.`); afficher(); };
    const bouton = (texte, n) => el('button', { class: 'large secondaire', type: 'button', text: texte, onclick: () => bouger(n) });
    return carte(el('h2', { text: 'Reprendre après un arrêt' }),
      el('p', { text: sem ? `Tu es en semaine ${sem} du programme.` : 'Le programme n’a pas encore commencé.' }),
      plan.reprise ? el('p', { class: 'discret', text: plan.reprise }) : null,
      sem > 1 ? bouton('Reculer d’une semaine', 1) : null,
      sem > 2 ? bouton('Revenir à la semaine 1', sem - 1) : null,
      sem && etat.decalage > 0 ? bouton('Avancer d’une semaine', -1) : null);
  }

  function vuePlus() {
    const zonePlan = el('textarea', { id: 'texte-plan', rows: 4, placeholder: 'Colle ici le plan envoyé par Claude' });
    const zoneDonnees = el('textarea', { id: 'texte-donnees', rows: 4, placeholder: 'Colle ici une sauvegarde' });
    const export_ = () => JSON.stringify({ app: 'suivi', plan: plan ? plan.nom : null, etat });
    return [el('h1', { text: 'Plan et données' }),
      carte(el('h2', { text: 'Bibliothèque d’exercices' }),
        el('p', { class: 'discret', text: 'Cherche un exercice, lis sa fiche, ouvre son animation, ajoute-le à ta séance.' }),
        el('button', { class: 'large', type: 'button', text: 'Ouvrir la bibliothèque', onclick: () => { fiche = null; aller('biblio'); } })),
      carte(el('h2', { text: 'Envoyer mes données à Claude' }),
        el('p', { class: 'discret', text: 'Copie tes données, puis colle-les dans la conversation. C’est aussi ta sauvegarde.' }),
        el('button', { class: 'large', type: 'button', text: 'Copier mes données', onclick: async () => { try { await navigator.clipboard.writeText(export_()); message('Données copiées.'); } catch (e) { message('La copie a été refusée par le téléphone.', true); } } }),
        el('a', { class: 'bouton large secondaire', download: `suivi-${auj()}.json`, href: 'data:application/json;charset=utf-8,' + encodeURIComponent(export_()), text: 'Télécharger un fichier de sauvegarde' })),
      ...(plan ? [carteReprise()] : []),
      carte(el('h2', { text: 'Plan' }),
        el('p', { text: plan ? `Plan chargé : ${plan.nom}.` : 'Aucun plan chargé.' }),
        el('p', { class: 'discret', text: 'Quand ton plan change, Claude t’envoie un nouveau plan. Colle-le ici : tes données sont conservées.' }),
        zonePlan,
        el('button', { class: 'large', type: 'button', text: 'Importer ce plan', onclick: () => {
          let p; try { p = JSON.parse(zonePlan.value); } catch (e) { message('Ce texte n’est pas un plan lisible. Copie-le en entier.', true); return; }
          const err = validerPlan(p);
          if (err.length) { message('Plan refusé : ' + err[0], true); return; }
          plan = p; etat.enCours = null;
          try { localStorage.setItem(CLE_PLAN, JSON.stringify(p)); } catch (e) { message('Le plan n’a pas pu être enregistré.', true); return; }
          enregistrer(); message(`Plan « ${p.nom} » importé.`); aller('jour');
        } })),
      carte(el('h2', { text: 'Restaurer une sauvegarde' }),
        el('p', { class: 'discret', text: 'Remplace toutes les données de ce téléphone par celles de la sauvegarde.' }),
        zoneDonnees,
        el('button', { class: 'large secondaire', type: 'button', text: 'Restaurer', onclick: (ev) => {
          let s; try { s = JSON.parse(zoneDonnees.value); } catch (e) { message('Ce texte n’est pas une sauvegarde lisible.', true); return; }
          const donnees = s && s.etat ? s.etat : s;
          if (!donnees || typeof donnees !== 'object' || (!donnees.v && !donnees.pesees)) { message('Ce texte n’est pas une sauvegarde de l’app.', true); return; }
          if (!ev.target.dataset.sur) { ev.target.dataset.sur = '1'; ev.target.textContent = 'Appuie encore pour remplacer mes données'; return; }
          etat = migrer(donnees); enregistrer(); message('Sauvegarde restaurée.'); aller('jour');
        } }))];
  }

  afficher();
  chargerPlan().then((nouveau) => { if (nouveau && !etat.enCours) afficher(); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
