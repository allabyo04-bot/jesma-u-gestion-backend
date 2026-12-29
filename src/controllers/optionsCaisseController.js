const { lireOptionsCaisse, ecrireOptionsCaisse } = require('../lib/optionsCaisse');

// GET /api/options-caisse   (tout compte connecté : la caisse en a besoin)
async function obtenirOptions(req, res) {
  res.json(await lireOptionsCaisse());
}

// PUT /api/options-caisse   { remisePourcent?, fraisPaiement?, tauxFraisPaiement? }   (ADMIN)
async function definirOptions(req, res) {
  try {
    const { remisePourcent, fraisPaiement, tauxFraisPaiement } = req.body || {};
    await ecrireOptionsCaisse({
      remisePourcent: remisePourcent === undefined ? undefined : !!remisePourcent,
      fraisPaiement: fraisPaiement === undefined ? undefined : !!fraisPaiement,
      tauxFraisPaiement,
    });
    res.json(await lireOptionsCaisse());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

module.exports = { obtenirOptions, definirOptions };
