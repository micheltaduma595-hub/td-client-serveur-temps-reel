const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const fichier = path.join(__dirname, 'uac_score.db');
const db = new sqlite3.Database(fichier);

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({ id: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, ligne) => {
      if (err) return reject(err);
      resolve(ligne);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, lignes) => {
      if (err) return reject(err);
      resolve(lignes);
    });
  });
}

async function initialiser() {
  await run('PRAGMA foreign_keys = ON');
  await run(`CREATE TABLE IF NOT EXISTS equipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nom TEXT NOT NULL UNIQUE,
    sigle TEXT NOT NULL,
    couleur TEXT NOT NULL DEFAULT '#1d4e89'
  )`);
  await run(`CREATE TABLE IF NOT EXISTS matchs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    equipe_dom INTEGER NOT NULL REFERENCES equipes(id),
    equipe_ext INTEGER NOT NULL REFERENCES equipes(id),
    score_dom INTEGER NOT NULL DEFAULT 0,
    score_ext INTEGER NOT NULL DEFAULT 0,
    statut TEXT NOT NULL DEFAULT 'A_VENIR',
    lieu TEXT,
    date_prevue TEXT,
    debut_periode INTEGER,
    minute_base INTEGER NOT NULL DEFAULT 0
  )`);
  await run(`CREATE TABLE IF NOT EXISTS evenements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id INTEGER NOT NULL REFERENCES matchs(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    equipe_id INTEGER REFERENCES equipes(id),
    joueur TEXT,
    minute INTEGER,
    cree_le TEXT NOT NULL
  )`);

  const colonnesMatch = await all('PRAGMA table_info(matchs)');
  if (!colonnesMatch.some((colonne) => colonne.name === 'tirs_dom')) {
    await run('ALTER TABLE matchs ADD COLUMN tirs_dom INTEGER NOT NULL DEFAULT 0');
  }
  if (!colonnesMatch.some((colonne) => colonne.name === 'tirs_ext')) {
    await run('ALTER TABLE matchs ADD COLUMN tirs_ext INTEGER NOT NULL DEFAULT 0');
  }
  if (!colonnesMatch.some((colonne) => colonne.name === 'buts_tirs_dom')) {
    await run('ALTER TABLE matchs ADD COLUMN buts_tirs_dom INTEGER NOT NULL DEFAULT 0');
  }
  if (!colonnesMatch.some((colonne) => colonne.name === 'buts_tirs_ext')) {
    await run('ALTER TABLE matchs ADD COLUMN buts_tirs_ext INTEGER NOT NULL DEFAULT 0');
  }
  if (!colonnesMatch.some((colonne) => colonne.name === 'repos_fin')) {
    await run('ALTER TABLE matchs ADD COLUMN repos_fin INTEGER');
  }
  if (!colonnesMatch.some((colonne) => colonne.name === 'phase_cible')) {
    await run('ALTER TABLE matchs ADD COLUMN phase_cible TEXT');
  }

  await run(`UPDATE matchs SET
    tirs_dom = (
      SELECT COUNT(*) FROM evenements
      WHERE match_id = matchs.id AND equipe_id = matchs.equipe_dom
        AND type IN ('TIR_AU_BUT', 'TIR_AU_BUT_RATE')
    ),
    tirs_ext = (
      SELECT COUNT(*) FROM evenements
      WHERE match_id = matchs.id AND equipe_id = matchs.equipe_ext
        AND type IN ('TIR_AU_BUT', 'TIR_AU_BUT_RATE')
    ),
    buts_tirs_dom = (
      SELECT COUNT(*) FROM evenements
      WHERE match_id = matchs.id AND equipe_id = matchs.equipe_dom
        AND type = 'TIR_AU_BUT'
    ),
    buts_tirs_ext = (
      SELECT COUNT(*) FROM evenements
      WHERE match_id = matchs.id AND equipe_id = matchs.equipe_ext
        AND type = 'TIR_AU_BUT'
    )`);

  const resultat = await get('SELECT COUNT(*) AS n FROM equipes');
  if (resultat.n === 0) {
    const exemples = [
      ['PREPA', 'PREPA', '#1d6589'],
      ['L1 GEOT', 'L1GEOT', '#8e1b1b'],
      ['L2 PHILO', 'L2PHILO', '#1b7a3e'],
      ['L1 IAGE', 'L1IAGE', '#6b3fa0']
    ];
    for (const equipe of exemples) {
      await run(
        'INSERT INTO equipes (nom, sigle, couleur) VALUES (?, ?, ?)',
        equipe
      );
    }
    console.log("Équipes d'exemple ajoutées");
  }
}

module.exports = { db, run, get, all, initialiser };
