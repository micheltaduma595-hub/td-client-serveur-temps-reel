// =====================================================================
//  commun.js : petites fonctions partagées par la page publique et la page admin
// =====================================================================

let decalage = 0;                                               // différence (ms) entre l'horloge du serveur et celle du navigateur

function caler(heureServeur) {                                  // appelée à chaque réception de données du serveur
  if (heureServeur) decalage = heureServeur - Date.now();       // mémorise l'écart pour que le chrono soit juste
}                                                               // fin de la fonction

function el(balise, classe, texte) {                            // crée un élément HTML en une ligne
  const e = document.createElement(balise);                     // crée la balise (div, span, li...)
  if (classe) e.className = classe;                             // lui donne une classe CSS si demandé
  if (texte !== undefined && texte !== null) e.textContent = texte; // texte sûr : textContent n'interprète jamais de HTML
  return e;                                                     // renvoie l'élément prêt à l'emploi
}                                                               // fin de la fonction

function minuteDe(match) {                                      // calcule la minute de jeu côté navigateur
  if (['REPOS_90', 'PAUSE_PROL'].includes(match.statut) && match.repos_fin) {
    return null;
  }
  if (!['MT1', 'MT2', 'PROL1', 'PROL2'].includes(match.statut) || !match.debut_periode) return null; // pas de chrono hors jeu
  const ecoule = Math.floor((Date.now() + decalage - match.debut_periode) / 60000); // minutes écoulées (horloge calée)
  const minute = match.minute_base + ecoule + 1;                // minute affichée
  if (match.statut === 'MT1' && minute > 45) return '45+' + (minute - 45); // temps additionnel 1re mi-temps
  if (match.statut === 'MT2' && minute > 90) return '90+' + (minute - 90); // temps additionnel 2e mi-temps
  if (match.statut === 'PROL1' && minute > 105) return '105+' + (minute - 105);
  if (match.statut === 'PROL2' && minute > 120) return '120+' + (minute - 120);
  return String(minute);                                        // minute normale
}                                                               // fin de la fonction

function etiquetteStatut(match) {                               // texte court affiché sur la carte d'un match
  const minute = minuteDe(match);                               // minute actuelle (ou null)
  switch (match.statut) {                                       // selon le statut...
    case 'A_VENIR': return heureCourte(match.date_prevue);      // à venir : l'heure prévue
    case 'MT1':                                                 // 1re mi-temps...
    case 'MT2':
    case 'PROL1':
    case 'PROL2': return minute + "'";                          // mi-temps ou prolongation
    case 'PAUSE': return 'Mi-temps';                            // pause
    case 'PAUSE_PROL': return 'Pause - prolongations';
    case 'TIRS_AU_BUT': return 'Tirs au but';
    case 'REPOS_90': return 'Repos après les 90 minutes';
    case 'TERMINE': return 'Terminé';                           // fin
    default: return match.statut;                               // cas imprévu : le code brut
  }                                                             // fin du switch
}                                                               // fin de la fonction

function estEnDirect(match) {                                   // vrai si le match se joue en ce moment
  return ['MT1', 'PAUSE', 'MT2', 'PROL1', 'PAUSE_PROL', 'PROL2', 'TIRS_AU_BUT', 'REPOS_90'].includes(match.statut);
}                                                               // fin de la fonction

function heureCourte(iso) {                                     // "2026-12-05T15:00" -> "sam. 5 déc., 15:00"
  if (!iso) return '';                                          // pas de date : texte vide
  const d = new Date(iso);                                      // transforme le texte en date
  if (isNaN(d)) return '';                                      // date invalide : texte vide
  return d.toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); // format français
}                                                               // fin de la fonction

const LIBELLES = {                                              // texte lisible de chaque type d'événement
  BUT: 'But',                                                   // but marqué
  PENALTY: 'Penalty',
  CORNER: 'Corner',
  TOUCHE: 'Touche',
  TEMPS_ADDITIONNEL: 'Temps additionnel',
  PROLONGATION: 'Prolongation',
  TIR_AU_BUT: 'Tir au but marqué',
  TIR_AU_BUT_RATE: 'Tir au but raté · 0',
  REPOS_APRES_90: 'Repos après les 90 minutes',
  CARTON_JAUNE: 'Carton jaune',                                 // avertissement
  CARTON_ROUGE: 'Carton rouge',                                 // expulsion
  COUP_ENVOI: 'Coup d\'envoi',                                  // début du match
  MI_TEMPS: 'Mi-temps',                                         // pause
  REPRISE: 'Reprise',                                           // début de la 2e mi-temps
  FIN: 'Fin du match'                                           // coup de sifflet final
};                                                              // fin de la table

function tirsAuButDe(match, equipeId) {
  return (match.evenements || []).filter((evenement) =>
    evenement.equipe_id === equipeId &&
    ['TIR_AU_BUT', 'TIR_AU_BUT_RATE'].includes(evenement.type)
  );
}

function afficherCasesTirsAuBut(parent, match, equipeId, sigle) {
  const tirs = tirsAuButDe(match, equipeId);
  const colonne = el('div', 'cases-tirs-equipe');
  const buts = tirs.filter((tir) => tir.type === 'TIR_AU_BUT').length;
  colonne.append(el('h4', null, `${sigle} · ${buts}/${tirs.length} buts`));

  const cases = el('div', 'cases-tirs');
  for (let index = 0; index < Math.max(5, tirs.length); index++) {
    const tir = tirs[index];
    const marque = tir && tir.type === 'TIR_AU_BUT';
    const manque = tir && tir.type === 'TIR_AU_BUT_RATE';
    const numero = index + 1;
    const classe = marque ? 'case-tir marque' : (manque ? 'case-tir rate' : 'case-tir');
    const cellule = el('span', classe, marque ? '✓' : (manque ? '0' : String(numero)));
    cellule.title = tir
      ? `Tir ${numero} : ${marque ? 'but marqué' : 'raté'}${tir.joueur ? ' · ' + tir.joueur : ''}`
      : `Tir ${numero} : en attente`;
    cases.append(cellule);
  }
  colonne.append(cases);
  if (tirs.length > 5) colonne.append(el('small', 'mort-subite', 'Mort subite'));
  parent.append(colonne);
}
