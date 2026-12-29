const { lireOptionsCaisse, ecrireOptionsCaisse, lireProprietaire, definirProprietaire } = require('../lib/optionsCaisse');

async function etatPourUtilisateur(user) {
  const proprietaire = await lireProprietaire();
  return {
    ...(await lireOptionsCaisse()),
    proprietaireDefini: !!proprietaire,
    peutModifier: user?.role === 'ADMIN' && (!proprietaire || proprietaire === user.nomUtilisateur),
  };
}

// GET /api/options-caisse   (tout compte connecté : la caisse en a besoin)
async function obtenirOptions(req, res) {
  res.json(await etatPourUtilisateur(req.user));
}

// PUT /api/options-caisse   { remisePourcent?, fraisPaiement?, tauxFraisPaiement? }   (ADMIN, et propriétaire s'il est défini)
async function definirOptions(req, res) {
  try {
    const proprietaire = await lireProprietaire();
    if (proprietaire && proprietaire !== req.user.nomUtilisateur) {
      return res.status(403).json({ error: 'Ces interrupteurs sont réservés à un autre compte administrateur.' });
    }
    const { remisePourcent, fraisPaiement, tauxFraisPaiement } = req.body || {};
    await ecrireOptionsCaisse({
      remisePourcent: remisePourcent === undefined ? undefined : !!remisePourcent,
      fraisPaiement: fraisPaiement === undefined ? undefined : !!fraisPaiement,
      tauxFraisPaiement,
    });
    res.json(await etatPourUtilisateur(req.user));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

// POST /api/options-caisse/reserver   (ADMIN)  : le compte qui clique devient le seul à pouvoir changer les interrupteurs.
async function reserverOptions(req, res) {
  const proprietaire = await lireProprietaire();
  if (proprietaire) {
    return res.status(400).json({ error: 'Les interrupteurs sont déjà réservés.' });
  }
  await definirProprietaire(req.user.nomUtilisateur);
  res.json(await etatPourUtilisateur(req.user));
}

module.exports = { obtenirOptions, definirOptions, reserverOptions };
