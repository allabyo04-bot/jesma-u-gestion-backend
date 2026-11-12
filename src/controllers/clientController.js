const prisma = require('../lib/prisma');
const { enregistrerActivite } = require('../lib/journal');
const { estClientSansFidelite } = require('../lib/fidelite');
const {
  MOTIFS_SANS_COORDONNEES, normaliserTelephone, coordonneesObligatoires, definirCoordonneesObligatoires,
} = require('../lib/coordonnees');

// Cherche un autre client portant déjà ce numéro (comparaison sur le numéro normalisé : les
// anciennes fiches peuvent avoir été saisies avec des espaces ou un indicatif).
async function clientAyantLeNumero(telNormalise, sauf = null) {
  const avecTel = await prisma.client.findMany({
    where: { telephone: { not: null }, ...(sauf ? { id: { not: sauf } } : {}) },
    select: { id: true, nomComplet: true, telephone: true },
  });
  return avecTel.find((c) => normaliserTelephone(c.telephone) === telNormalise) || null;
}

// GET /api/clients?q=recherche
async function listerClients(req, res) {
  const { q } = req.query;
  const where = q
    ? { OR: [{ nomComplet: { contains: q, mode: 'insensitive' } }, { telephone: { contains: q } }] }
    : {};
  const clients = await prisma.client.findMany({ where, orderBy: { nomComplet: 'asc' } });

  // Avoir encore disponible par client (somme des avoirs ACTIFS issus de ses ventes),
  // pour l'afficher directement sur la carte du client dans la liste.
  const avoirsActifs = await prisma.avoir.findMany({
    where: { statut: 'ACTIF', venteOrigine: { clientId: { not: null } } },
    select: { montant: true, venteOrigine: { select: { clientId: true } } },
  });
  const totalParClient = {};
  for (const a of avoirsActifs) {
    const cid = a.venteOrigine.clientId;
    totalParClient[cid] = (totalParClient[cid] || 0) + Number(a.montant);
  }

  res.json(clients.map((c) => ({ ...c, avoirActifTotal: totalParClient[c.id] || 0 })));
}

// POST /api/clients   { nomComplet, telephone, email? }
async function creerClient(req, res) {
  const { nomComplet, telephone, email } = req.body;
  if (!nomComplet) return res.status(400).json({ error: 'Nom complet requis.' });
  if (!telephone || !telephone.trim()) return res.status(400).json({ error: 'Le téléphone est requis.' });

  // Règle « coordonnées obligatoires » active : numéro valide exigé (10 chiffres), enregistré sous sa
  // forme normalisée, et refusé s'il appartient déjà à un autre client.
  let telephoneEnregistre = telephone.trim();
  if (await coordonneesObligatoires()) {
    const tel = normaliserTelephone(telephone);
    if (!tel) {
      return res.status(400).json({ error: 'Numéro de téléphone invalide : 10 chiffres (ex. 07 07 07 07 07). Les formats +225 et 00225 sont acceptés.' });
    }
    const existant = await clientAyantLeNumero(tel);
    if (existant) {
      return res.status(409).json({ error: `Ce numéro appartient déjà au client « ${existant.nomComplet} ». Cherchez-le par son numéro.` });
    }
    telephoneEnregistre = tel;
  }

  const client = await prisma.client.create({
    data: { nomComplet, telephone: telephoneEnregistre, email: email || null },
  });
  res.status(201).json(client);
}

// GET /api/clients/:id
async function obtenirClient(req, res) {
  const client = await prisma.client.findUnique({
    where: { id: Number(req.params.id) },
    include: {
      recompensesFidelite: true,
      ventes: {
        where: { statut: 'VALIDEE' },
        include: { lignes: { include: { article: true } }, lieu: true, vendeur: true },
        orderBy: { createdAt: 'desc' },
      },
    },
  });
  if (!client) return res.status(404).json({ error: 'Client introuvable.' });

  // Avoirs de la cliente : ceux issus de ses achats (retours), utilisés ou non.
  const avoirs = await prisma.avoir.findMany({
    where: { venteOrigine: { clientId: client.id } },
    include: {
      venteOrigine: { select: { numero: true } },
      venteUtilisation: { select: { numero: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  res.json({ ...client, avoirs });
}

// PUT /api/clients/:id   { nomComplet?, telephone?, email? }
async function modifierClient(req, res) {
  const id = Number(req.params.id);
  const { nomComplet, telephone, email } = req.body;

  const client = await prisma.client.findUnique({ where: { id } });
  if (!client) return res.status(404).json({ error: 'Client introuvable.' });

  if (telephone !== undefined && !telephone.trim()) {
    return res.status(400).json({ error: 'Le téléphone est requis.' });
  }

  let nouveauTelephone = telephone !== undefined ? telephone.trim() : client.telephone;
  if (telephone !== undefined && (await coordonneesObligatoires())) {
    const tel = normaliserTelephone(telephone);
    if (!tel) {
      return res.status(400).json({ error: 'Numéro de téléphone invalide : 10 chiffres (ex. 07 07 07 07 07). Les formats +225 et 00225 sont acceptés.' });
    }
    const existant = await clientAyantLeNumero(tel, id);
    if (existant) {
      return res.status(409).json({ error: `Ce numéro appartient déjà au client « ${existant.nomComplet} ».` });
    }
    nouveauTelephone = tel;
  }
  const misAJour = await prisma.client.update({
    where: { id },
    data: {
      nomComplet: nomComplet ?? client.nomComplet,
      telephone: nouveauTelephone,
      email: email !== undefined ? (email || null) : client.email,
    },
  });
  res.json(misAJour);
}

// GET /api/clients/regle-coordonnees   (tout compte connecté : la caisse en a besoin)
async function regleCoordonnees(req, res) {
  res.json({
    obligatoire: await coordonneesObligatoires(),
    motifs: Object.entries(MOTIFS_SANS_COORDONNEES).map(([code, libelle]) => ({ code, libelle })),
  });
}

// PUT /api/clients/regle-coordonnees   { obligatoire: boolean }   (ADMIN)
// Allume ou éteint la règle « coordonnées obligatoires à la caisse ». Éteinte au départ : à
// allumer seulement après l'accord de la responsable.
async function definirRegleCoordonnees(req, res) {
  const { obligatoire } = req.body;
  if (typeof obligatoire !== 'boolean') {
    return res.status(400).json({ error: 'Le champ « obligatoire » (vrai ou faux) est requis.' });
  }
  await definirCoordonneesObligatoires(obligatoire);
  await enregistrerActivite(prisma, {
    type: 'REGLE_COORDONNEES',
    description: obligatoire
      ? 'Coordonnées clients rendues obligatoires à la caisse (dérogation motivée possible).'
      : 'Coordonnées clients non obligatoires à la caisse.',
    utilisateurId: req.user.id,
  });
  res.json({ obligatoire });
}

// Clients réellement joignables : ni comptoir, ni compte générique (ex. « Livraison »), avec téléphone.
async function clientsJoignables() {
  const clients = await prisma.client.findMany({
    where: { estComptoir: false, telephone: { not: null } },
    select: { id: true, nomComplet: true, telephone: true, estComptoir: true, derniereRelanceLe: true, derniereRemerciementLe: true },
  });
  return clients.filter((c) => !estClientSansFidelite(c));
}

// GET /api/clients/a-relancer?mois=3   (ADMIN)
// Clients qui ont déjà acheté, ont un téléphone, et n'ont rien acheté depuis plus de N mois. Les plus
// récemment « perdus » en premier : ce sont les plus faciles à retrouver. « dejaRelance » = un message
// a été envoyé depuis leur dernier achat.
async function listerARelancer(req, res) {
  const mois = Math.min(36, Math.max(1, Number(req.query.mois) || 3));
  const limite = new Date();
  limite.setMonth(limite.getMonth() - mois);

  const clients = await clientsJoignables();
  if (clients.length === 0) return res.json({ mois, total: 0, clients: [] });

  const stats = await prisma.vente.groupBy({
    by: ['clientId'],
    where: { statut: 'VALIDEE', clientId: { in: clients.map((c) => c.id) } },
    _max: { createdAt: true },
    _count: { _all: true },
    _sum: { totalNet: true },
  });
  const statParClient = Object.fromEntries(stats.map((x) => [x.clientId, x]));

  const aRelancer = [];
  for (const c of clients) {
    const st = statParClient[c.id];
    if (!st || !st._max.createdAt || st._max.createdAt >= limite) continue;
    const dernierAchat = st._max.createdAt;
    aRelancer.push({
      id: c.id,
      nomComplet: c.nomComplet,
      telephone: c.telephone,
      nbAchats: st._count._all,
      totalDepense: Number(st._sum.totalNet || 0),
      dernierAchat,
      joursDepuisDernierAchat: Math.floor((Date.now() - new Date(dernierAchat).getTime()) / 86400000),
      derniereRelanceLe: c.derniereRelanceLe,
      dejaRelance: !!c.derniereRelanceLe && c.derniereRelanceLe > dernierAchat,
    });
  }
  aRelancer.sort((a, b) => new Date(b.dernierAchat) - new Date(a.dernierAchat));
  res.json({ mois, total: aRelancer.length, clients: aRelancer });
}

// GET /api/clients/a-remercier?dateDebut=&dateFin=   (ADMIN)
// Clients qui ont acheté pendant la période, qui n'ont AUCUN solde dû (aucune vente à crédit non
// soldée), avec leur nombre d'achats depuis toujours (1 = nouveau client) et leur téléphone.
// « dejaRemercie » = un message de remerciement a été envoyé depuis leur dernier achat de la période.
async function listerARemercier(req, res) {
  const { dateDebut, dateFin } = req.query;
  const periode = {};
  if (dateDebut) { const d = new Date(dateDebut); d.setHours(0, 0, 0, 0); periode.gte = d; }
  if (dateFin) { const d = new Date(dateFin); d.setHours(23, 59, 59, 999); periode.lte = d; }

  const clients = await clientsJoignables();
  if (clients.length === 0) return res.json({ total: 0, clients: [] });
  const ids = clients.map((c) => c.id);

  const [dansPeriode, depuisToujours, creditsOuverts] = await Promise.all([
    prisma.vente.groupBy({
      by: ['clientId'],
      where: { statut: 'VALIDEE', clientId: { in: ids }, ...(Object.keys(periode).length ? { createdAt: periode } : {}) },
      _max: { createdAt: true }, _count: { _all: true }, _sum: { totalNet: true },
    }),
    prisma.vente.groupBy({
      by: ['clientId'],
      where: { statut: 'VALIDEE', clientId: { in: ids } },
      _count: { _all: true },
    }),
    prisma.vente.findMany({
      where: { statut: 'VALIDEE', typeVente: 'CREDIT', clientId: { in: ids } },
      select: { clientId: true, totalNet: true, paiements: { select: { montant: true } }, reglements: { select: { montant: true } } },
    }),
  ]);

  const periodeParClient = Object.fromEntries(dansPeriode.map((x) => [x.clientId, x]));
  const totalParClient = Object.fromEntries(depuisToujours.map((x) => [x.clientId, x._count._all]));
  const clientsAvecSolde = new Set();
  for (const v of creditsOuverts) {
    const paye = v.paiements.reduce((s, p) => s + Number(p.montant), 0) + v.reglements.reduce((s, r) => s + Number(r.montant), 0);
    if (Number(v.totalNet) - paye > 1) clientsAvecSolde.add(v.clientId);
  }

  const liste = [];
  for (const c of clients) {
    const st = periodeParClient[c.id];
    if (!st || clientsAvecSolde.has(c.id)) continue;
    const dernierAchat = st._max.createdAt;
    liste.push({
      id: c.id,
      nomComplet: c.nomComplet,
      telephone: c.telephone,
      achatsPeriode: st._count._all,
      montantPeriode: Number(st._sum.totalNet || 0),
      nbAchatsTotal: totalParClient[c.id] || st._count._all,
      nouveau: (totalParClient[c.id] || st._count._all) === 1,
      dernierAchat,
      derniereRemerciementLe: c.derniereRemerciementLe,
      dejaRemercie: !!c.derniereRemerciementLe && c.derniereRemerciementLe >= dernierAchat,
    });
  }
  liste.sort((a, b) => new Date(b.dernierAchat) - new Date(a.dernierAchat));
  res.json({ total: liste.length, clients: liste });
}

// POST /api/clients/:id/relance   { fait: boolean }   (ADMIN)
async function marquerRelance(req, res) {
  const id = Number(req.params.id);
  const client = await prisma.client.findUnique({ where: { id } });
  if (!client) return res.status(404).json({ error: 'Client introuvable.' });
  const maj = await prisma.client.update({
    where: { id },
    data: { derniereRelanceLe: req.body.fait === false ? null : new Date() },
    select: { id: true, derniereRelanceLe: true },
  });
  res.json(maj);
}

// POST /api/clients/:id/remerciement   { fait: boolean }   (ADMIN)
async function marquerRemerciement(req, res) {
  const id = Number(req.params.id);
  const client = await prisma.client.findUnique({ where: { id } });
  if (!client) return res.status(404).json({ error: 'Client introuvable.' });
  const maj = await prisma.client.update({
    where: { id },
    data: { derniereRemerciementLe: req.body.fait === false ? null : new Date() },
    select: { id: true, derniereRemerciementLe: true },
  });
  res.json(maj);
}

module.exports = {
  listerClients, creerClient, obtenirClient, modifierClient,
  regleCoordonnees, definirRegleCoordonnees, listerARelancer, listerARemercier, marquerRelance, marquerRemerciement,
};
