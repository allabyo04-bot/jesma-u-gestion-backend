const express = require('express');
const router = express.Router();
const {
  listerClients, creerClient, obtenirClient, modifierClient,
  regleCoordonnees, definirRegleCoordonnees, listerARelancer, listerARemercier, marquerRelance, marquerRemerciement,
} = require('../controllers/clientController');
const { requireAuth, requireRole } = require('../middleware/auth');

router.get('/', requireAuth, listerClients);
router.post('/', requireAuth, creerClient);
// Routes fixes AVANT « /:id », sinon « /a-relancer » serait lu comme un identifiant.
router.get('/regle-coordonnees', requireAuth, regleCoordonnees);
router.put('/regle-coordonnees', requireAuth, requireRole('ADMIN'), definirRegleCoordonnees);
router.get('/a-relancer', requireAuth, requireRole('ADMIN'), listerARelancer);
router.get('/a-remercier', requireAuth, requireRole('ADMIN'), listerARemercier);
router.get('/:id', requireAuth, obtenirClient);
router.put('/:id', requireAuth, modifierClient);
router.post('/:id/relance', requireAuth, requireRole('ADMIN'), marquerRelance);
router.post('/:id/remerciement', requireAuth, requireRole('ADMIN'), marquerRemerciement);

module.exports = router;
