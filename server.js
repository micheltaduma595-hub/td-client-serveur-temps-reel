const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { run, get, all, initialiser } = require('./db');

const app = express();
const serveur = http.createServer(app);
const io = new Server(serveur);
const PORT = Number(process.env.PORT) || 3000;
const CODE_ADMIN = process.env.CODE_ADMIN || 'uac2026';

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const EN_JEU = ['MT1', 'MT2', 'PROL1', 'PROL2'];
const REPOS_APRES_90 = 15 * 60 * 1000;
const REPOS_PROLONGATIONS = 5 * 60 * 1000;
const SUIVANT = {
  A_VENIR: 'MT1',
  MT1: 'PAUSE',
  PAUSE: 'MT2',
  MT2: 'TERMINE',
  PROL1: 'PAUSE_PROL',
  PAUSE_PROL: 'PROL2',
  PROL2: 'TERMINE'
};
const EVENEMENT_AUTO = {
  MT1: 'COUP_ENVOI',
  PAUSE: 'MI_TEMPS',
  MT2: 'REPRISE',
  PROL1: 'PROLONGATION',
  PAUSE_PROL: 'MI_TEMPS',
  PROL2: 'REPRISE',
  TERMINE: 'FIN'
};
const TYPE_MANUELS = [
  'BUT',
  'PENALTY',
  'CORNER',
  'TOUCHE',
  'TEMPS_ADDITIONNEL',
  'CARTON_JAUNE',
  'CARTON_ROUGE',
  'TIR_AU_BUT',
  'TIR_AU_BUT_RATE'
];

const SQL_MATCH = `
  SELECT m.*,
         d.nom AS nom_dom, d.sigle AS sigle_dom, d.couleur AS couleur_dom,
         e.nom AS nom_ext, e.sigle AS sigle_ext, e.couleur AS couleur_ext
  FROM matchs m
  JOIN equipes d ON d.id = m.equipe_dom
  JOIN equipes e ON e.id = m.equipe_ext
`;

function route(fonction) {
  return (req, res, next) => {
    Promise.resolve(fonction(req, res, next)).catch(next);
  };
}

function verifierAdmin(req, res, next) {
  if (!CODE_ADMIN || req.get('x-code-admin') !== CODE_ADMIN) {
    return res.status(401).json({ erreur: 'Code administrateur incorrect' });
  }
  next();
}

function minutesActuelle(match) {
  if (!EN_JEU.includes(match.statut) || !match.debut_periode) return null;
  const ecoulees = Math.floor((Date.now() - match.debut_periode) / 60000);
  return match.minute_base + ecoulees + 1;
}

function seanceTirsTerminee(match) {
  if (match.tirs_dom !== match.tirs_ext) return false;
  const difference = Math.abs(match.buts_tirs_dom - match.buts_tirs_ext);
  return match.tirs_dom >= 5
    ? difference > 0
    : difference > 5 - match.tirs_dom;
}

async function finaliserSeancesDecidees() {
  const matchs = await all("SELECT * FROM matchs WHERE statut = 'TIRS_AU_BUT'");
  for (const match of matchs) {
    if (!seanceTirsTerminee(match)) continue;
    const fin = await run(
      "UPDATE matchs SET statut = 'TERMINE' WHERE id = ? AND statut = 'TIRS_AU_BUT'",
      [match.id]
    );
    if (fin.changes) {
      await run(
        'INSERT INTO evenements (match_id, type, minute, cree_le) VALUES (?, ?, ?, ?)',
        [match.id, 'FIN', null, new Date().toISOString()]
      );
    }
  }
}

async function matchComplet(id) {
  const match = await get(SQL_MATCH + ' WHERE m.id = ?', [id]);
  if (!match) return null;
  match.evenements = await all(
    'SELECT * FROM evenements WHERE match_id = ? ORDER BY id ASC',
    [id]
  );
  match.heure_serveur = Date.now();
  return match;
}

async function calculerClassement() {
  const equipes = await all('SELECT * FROM equipes ORDER BY nom');
  const matchs = await all("SELECT * FROM matchs WHERE statut = 'TERMINE'");
  const table = new Map(equipes.map((equipe) => [equipe.id, {
    id: equipe.id,
    nom: equipe.nom,
    sigle: equipe.sigle,
    couleur: equipe.couleur,
    j: 0,
    g: 0,
    n: 0,
    p: 0,
    bp: 0,
    bc: 0,
    diff: 0,
    pts: 0
  }]));

  for (const match of matchs) {
    const domicile = table.get(match.equipe_dom);
    const exterieur = table.get(match.equipe_ext);
    if (!domicile || !exterieur) continue;

    domicile.j++;
    exterieur.j++;
    domicile.bp += match.score_dom;
    domicile.bc += match.score_ext;
    exterieur.bp += match.score_ext;
    exterieur.bc += match.score_dom;

    if (match.score_dom > match.score_ext) {
      domicile.g++;
      exterieur.p++;
      domicile.pts += 3;
    } else if (match.score_dom < match.score_ext) {
      exterieur.g++;
      domicile.p++;
      exterieur.pts += 3;
    } else {
      domicile.n++;
      exterieur.n++;
      domicile.pts++;
      exterieur.pts++;
    }
  }

  const lignes = Array.from(table.values());
  lignes.forEach((equipe) => {
    equipe.diff = equipe.bp - equipe.bc;
  });
  lignes.sort((a, b) =>
    b.pts - a.pts ||
    b.diff - a.diff ||
    b.bp - a.bp ||
    a.nom.localeCompare(b.nom, 'fr')
  );
  return lignes;
}

async function diffuserMatch(id) {
  const match = await matchComplet(id);
  if (!match) return null;
  io.emit('match_maj', match);
  if (match.statut === 'TERMINE') {
    io.emit('classement_maj', await calculerClassement());
  }
  return match;
}

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'Index.html'));
});

app.get('/api/equipes', route(async (req, res) => {
  res.json(await all('SELECT * FROM equipes ORDER BY nom'));
}));

app.get('/api/matchs', route(async (req, res) => {
  const matchs = await all(SQL_MATCH + ` ORDER BY
    CASE
      WHEN m.statut IN ('MT1', 'PAUSE', 'MT2') THEN 0
      WHEN m.statut = 'A_VENIR' THEN 1
      ELSE 2
    END,
    CASE WHEN m.statut = 'A_VENIR' THEN m.date_prevue END ASC,
    CASE WHEN m.statut = 'TERMINE' THEN m.id END DESC,
    m.id ASC`);
  const heure = Date.now();
  matchs.forEach((match) => {
    match.heure_serveur = heure;
  });
  res.json(matchs);
}));

app.get('/api/matchs/:id', route(async (req, res) => {
  const match = await matchComplet(req.params.id);
  if (!match) return res.status(404).json({ erreur: 'Match introuvable' });
  res.json(match);
}));

app.get('/api/classement', route(async (req, res) => {
  res.json(await calculerClassement());
}));

app.post('/api/verifier-code', verifierAdmin, (req, res) => {
  res.json({ ok: true });
});

app.post('/api/matchs/:id/prolongations', verifierAdmin, route(async (req, res) => {
  const match = await get('SELECT * FROM matchs WHERE id = ?', [req.params.id]);
  if (!match) return res.status(404).json({ erreur: 'Match introuvable' });
  if (match.statut !== 'MT2') {
    return res.status(400).json({ erreur: 'Les prolongations doivent commencer après la deuxième mi-temps' });
  }
  if (match.score_dom !== match.score_ext) {
    return res.status(400).json({ erreur: 'Les prolongations ne sont nécessaires que pour départager un match nul' });
  }

  await run(
    'UPDATE matchs SET statut = ?, debut_periode = NULL, minute_base = ?, repos_fin = ?, phase_cible = ? WHERE id = ?',
    ['REPOS_90', 90, Date.now() + REPOS_APRES_90, 'PROL1', match.id]
  );
  await run(
    'INSERT INTO evenements (match_id, type, minute, cree_le) VALUES (?, ?, ?, ?)',
    [match.id, 'REPOS_APRES_90', 90, new Date().toISOString()]
  );
  res.json(await diffuserMatch(match.id));
}));

app.post('/api/matchs/:id/tirs-au-but', verifierAdmin, route(async (req, res) => {
  const match = await get('SELECT * FROM matchs WHERE id = ?', [req.params.id]);
  if (!match) return res.status(404).json({ erreur: 'Match introuvable' });
  if (!['MT2', 'PROL2'].includes(match.statut) || match.score_dom !== match.score_ext) {
    return res.status(400).json({ erreur: 'Les tirs au but sont réservés à un match nul' });
  }

  await run(
    'UPDATE matchs SET statut = ?, debut_periode = NULL, minute_base = ?, repos_fin = ?, phase_cible = ? WHERE id = ?',
    ['REPOS_90', match.minute_base, Date.now() + REPOS_APRES_90, 'TIRS_AU_BUT', match.id]
  );
  await run(
    'INSERT INTO evenements (match_id, type, minute, cree_le) VALUES (?, ?, ?, ?)',
    [match.id, 'REPOS_APRES_90', match.minute_base, new Date().toISOString()]
  );
  res.json(await diffuserMatch(match.id));
}));

app.post('/api/matchs/:id/phase-suivante', verifierAdmin, route(async (req, res) => {
  const match = await get('SELECT * FROM matchs WHERE id = ?', [req.params.id]);
  if (!match) return res.status(404).json({ erreur: 'Match introuvable' });
  if (!['REPOS_90', 'PAUSE_PROL'].includes(match.statut)) {
    return res.status(400).json({ erreur: "Aucune phase de repos n'est en cours" });
  }
  if (!match.repos_fin || Date.now() < match.repos_fin) {
    return res.status(400).json({ erreur: 'Le temps de repos n’est pas terminé' });
  }

  if (match.statut === 'REPOS_90' && match.phase_cible === 'PROL1') {
    await run(
      'UPDATE matchs SET statut = ?, debut_periode = ?, minute_base = ?, repos_fin = NULL, phase_cible = NULL WHERE id = ?',
      ['PROL1', Date.now(), 90, match.id]
    );
    await run(
      'INSERT INTO evenements (match_id, type, minute, cree_le) VALUES (?, ?, ?, ?)',
      [match.id, 'PROLONGATION', 91, new Date().toISOString()]
    );
  } else if (match.statut === 'REPOS_90' && match.phase_cible === 'TIRS_AU_BUT') {
    await run(
      'UPDATE matchs SET statut = ?, debut_periode = NULL, repos_fin = NULL, phase_cible = NULL WHERE id = ?',
      ['TIRS_AU_BUT', match.id]
    );
  } else if (match.statut === 'PAUSE_PROL') {
    await run(
      'UPDATE matchs SET statut = ?, debut_periode = ?, minute_base = ?, repos_fin = NULL, phase_cible = NULL WHERE id = ?',
      ['PROL2', Date.now(), 105, match.id]
    );
    await run(
      'INSERT INTO evenements (match_id, type, minute, cree_le) VALUES (?, ?, ?, ?)',
      [match.id, 'REPRISE', 106, new Date().toISOString()]
    );
  }
  res.json(await diffuserMatch(match.id));
}));

app.post('/api/equipes', verifierAdmin, route(async (req, res) => {
  const nom = String(req.body.nom || '').trim();
  const sigle = String(req.body.sigle || '').trim().toUpperCase().slice(0, 8);
  const couleur = String(req.body.couleur || '#1d4e89');
  if (!nom || !sigle) {
    return res.status(400).json({ erreur: 'Nom et sigle obligatoires' });
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(couleur)) {
    return res.status(400).json({ erreur: 'Couleur invalide' });
  }

  try {
    const result = await run(
      'INSERT INTO equipes (nom, sigle, couleur) VALUES (?, ?, ?)',
      [nom, sigle, couleur]
    );
    io.emit('equipes_maj');
    res.status(201).json({ id: result.id, nom, sigle, couleur });
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT') {
      return res.status(409).json({ erreur: 'Cette équipe existe déjà' });
    }
    throw err;
  }
}));

app.post('/api/matchs', verifierAdmin, route(async (req, res) => {
  const domicile = Number(req.body.equipe_dom);
  const exterieur = Number(req.body.equipe_ext);
  if (!Number.isInteger(domicile) || !Number.isInteger(exterieur) ||
      domicile === exterieur) {
    return res.status(400).json({ erreur: 'Choisissez deux équipes différentes' });
  }

  const equipes = await all(
    'SELECT id FROM equipes WHERE id IN (?, ?)',
    [domicile, exterieur]
  );
  if (equipes.length !== 2) {
    return res.status(400).json({ erreur: 'Équipe introuvable' });
  }

  const lieu = String(req.body.lieu || "Terrain de l'UAC").trim();
  const date = String(req.body.date_prevue || new Date().toISOString());
  if (Number.isNaN(Date.parse(date))) {
    return res.status(400).json({ erreur: 'Date du match invalide' });
  }

  const result = await run(
    'INSERT INTO matchs (equipe_dom, equipe_ext, lieu, date_prevue) VALUES (?, ?, ?, ?)',
    [domicile, exterieur, lieu, date]
  );
  res.status(201).json(await diffuserMatch(result.id));
}));

app.post('/api/matchs/:id/statut', verifierAdmin, route(async (req, res) => {
  const match = await get('SELECT * FROM matchs WHERE id = ?', [req.params.id]);
  if (!match) return res.status(404).json({ erreur: 'Match introuvable' });

  if (match.statut === 'MT2' && match.score_dom === match.score_ext) {
    return res.status(400).json({ erreur: 'Choisissez les prolongations ou les tirs au but avant de terminer les 90 minutes' });
  }
  if (match.statut === 'PAUSE_PROL') {
    return res.status(400).json({ erreur: 'Utilisez le bouton de repos pour lancer la deuxième prolongation' });
  }
  if (match.statut === 'PROL1') {
    await run(
      'UPDATE matchs SET statut = ?, debut_periode = NULL, repos_fin = ?, phase_cible = ? WHERE id = ?',
      ['PAUSE_PROL', Date.now() + REPOS_PROLONGATIONS, 'PROL2', match.id]
    );
    await run(
      'INSERT INTO evenements (match_id, type, minute, cree_le) VALUES (?, ?, ?, ?)',
      [match.id, 'MI_TEMPS', 105, new Date().toISOString()]
    );
    return res.json(await diffuserMatch(match.id));
  }

  const nouveau = SUIVANT[match.statut];
  if (!nouveau) {
    return res.status(400).json({ erreur: 'Le match est déjà terminé' });
  }

  const minute = minutesActuelle(match);
  const debut = EN_JEU.includes(nouveau) ? Date.now() : null;
  const base = nouveau === 'MT2' ? 45 : (nouveau === 'PROL1' ? 90 : (nouveau === 'PROL2' ? 105 : 0));
  await run(
    'UPDATE matchs SET statut = ?, debut_periode = ?, minute_base = ? WHERE id = ?',
    [nouveau, debut, base, match.id]
  );
  await run(
    'INSERT INTO evenements (match_id, type, minute, cree_le) VALUES (?, ?, ?, ?)',
    [
      match.id,
      EVENEMENT_AUTO[nouveau],
      nouveau === 'MT1' ? 1 : (nouveau === 'MT2' ? 46 : (nouveau === 'PROL1' ? 91 : (nouveau === 'PROL2' ? 106 : (minute || null)))),
      new Date().toISOString()
    ]
  );
  res.json(await diffuserMatch(match.id));
}));

app.post('/api/matchs/:id/evenements', verifierAdmin, route(async (req, res) => {
  const match = await get('SELECT * FROM matchs WHERE id = ?', [req.params.id]);
  if (!match) return res.status(404).json({ erreur: 'Match introuvable' });
  if (!EN_JEU.includes(match.statut) && match.statut !== 'TIRS_AU_BUT') {
    return res.status(400).json({ erreur: "Le match n'est pas en cours de jeu" });
  }

  const type = req.body.type;
  const equipe = Number(req.body.equipe_id);
  const joueur = String(req.body.joueur || '').trim().slice(0, 80);
  const tirAuBut = ['TIR_AU_BUT', 'TIR_AU_BUT_RATE'].includes(type);
  if (!TYPE_MANUELS.includes(type)) {
    return res.status(400).json({ erreur: "Type d'événement inconnu" });
  }
  if (tirAuBut && match.statut !== 'TIRS_AU_BUT') {
    return res.status(400).json({ erreur: "La séance de tirs au but n'est pas active" });
  }
  if (!tirAuBut && match.statut === 'TIRS_AU_BUT') {
    return res.status(400).json({ erreur: "Utilisez uniquement les tirs au but pendant cette séance" });
  }
  if (equipe !== match.equipe_dom && equipe !== match.equipe_ext) {
    return res.status(400).json({ erreur: 'Cette équipe ne joue pas ce match' });
  }

  const minute = tirAuBut ? null : minutesActuelle(match);
  await run(
    `INSERT INTO evenements
      (match_id, type, equipe_id, joueur, minute, cree_le)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [match.id, type, equipe, joueur || null, minute, new Date().toISOString()]
  );
  if (type === 'BUT' || type === 'PENALTY') {
    const colonne = equipe === match.equipe_dom ? 'score_dom' : 'score_ext';
    await run(`UPDATE matchs SET ${colonne} = ${colonne} + 1 WHERE id = ?`, [match.id]);
  }
  if (tirAuBut) {
    const tentatives = equipe === match.equipe_dom ? 'tirs_dom' : 'tirs_ext';
    await run(`UPDATE matchs SET ${tentatives} = ${tentatives} + 1 WHERE id = ?`, [match.id]);
    if (type === 'TIR_AU_BUT') {
      const buts = equipe === match.equipe_dom ? 'buts_tirs_dom' : 'buts_tirs_ext';
      await run(`UPDATE matchs SET ${buts} = ${buts} + 1 WHERE id = ?`, [match.id]);
    }
    const resultatTirs = await get('SELECT * FROM matchs WHERE id = ?', [match.id]);
    if (seanceTirsTerminee(resultatTirs)) {
      const fin = await run(
        "UPDATE matchs SET statut = 'TERMINE' WHERE id = ? AND statut = 'TIRS_AU_BUT'",
        [match.id]
      );
      if (fin.changes) {
        await run(
          'INSERT INTO evenements (match_id, type, minute, cree_le) VALUES (?, ?, ?, ?)',
          [match.id, 'FIN', null, new Date().toISOString()]
        );
      }
    }
  }
  res.status(201).json(await diffuserMatch(match.id));
}));

app.delete('/api/matchs/:id/evenements/dernier', verifierAdmin, route(async (req, res) => {
  const match = await get('SELECT * FROM matchs WHERE id = ?', [req.params.id]);
  if (!match) return res.status(404).json({ erreur: 'Match introuvable' });

  const evenement = await get(
    `SELECT * FROM evenements
     WHERE match_id = ? AND type IN (
       'BUT', 'PENALTY', 'CORNER', 'TOUCHE',
       'TEMPS_ADDITIONNEL', 'CARTON_JAUNE',
       'CARTON_ROUGE', 'TIR_AU_BUT', 'TIR_AU_BUT_RATE'
     )
     ORDER BY id DESC LIMIT 1`,
    [match.id]
  );
  if (!evenement) {
    return res.status(400).json({ erreur: "Aucune saisie à annuler" });
  }

  await run('DELETE FROM evenements WHERE id = ?', [evenement.id]);
  if (evenement.type === 'BUT' || evenement.type === 'PENALTY') {
    const colonne = evenement.equipe_id === match.equipe_dom ? 'score_dom' : 'score_ext';
    await run(
      `UPDATE matchs SET ${colonne} = MAX(${colonne} - 1, 0) WHERE id = ?`,
      [match.id]
    );
  }
  if (evenement.type === 'TIR_AU_BUT' || evenement.type === 'TIR_AU_BUT_RATE') {
    const colonne = evenement.equipe_id === match.equipe_dom ? 'tirs_dom' : 'tirs_ext';
    await run(
      `UPDATE matchs SET ${colonne} = MAX(${colonne} - 1, 0) WHERE id = ?`,
      [match.id]
    );
    if (evenement.type === 'TIR_AU_BUT') {
      const buts = evenement.equipe_id === match.equipe_dom ? 'buts_tirs_dom' : 'buts_tirs_ext';
      await run(
        `UPDATE matchs SET ${buts} = MAX(${buts} - 1, 0) WHERE id = ?`,
        [match.id]
      );
    }
    if (match.statut === 'TERMINE') {
      await run(
        "UPDATE matchs SET statut = 'TIRS_AU_BUT' WHERE id = ?",
        [match.id]
      );
      await run(
        "DELETE FROM evenements WHERE match_id = ? AND type = 'FIN'",
        [match.id]
      );
    }
  }
  res.json(await diffuserMatch(match.id));
}));

io.on('connection', (socket) => {
  io.emit('spectateurs', io.engine.clientsCount);
  socket.on('disconnect', () => {
    io.emit('spectateurs', io.engine.clientsCount);
  });
});

initialiser()
  .then(finaliserSeancesDecidees)
  .then(() => {
    serveur.listen(PORT, () => {
      console.log(`UAC Score en direct : http://localhost:${PORT}`);
      console.log(`Table de marque : http://localhost:${PORT}/admin.html`);
      if (!process.env.CODE_ADMIN) {
        console.warn('CODE_ADMIN non défini : le code local par défaut est utilisé.');
      }
    });
  })
  .catch((err) => {
    console.error('Impossible de lancer la base de données', err);
    process.exit(1);
  });
