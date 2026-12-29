const express = require('express');
const router = express.Router();
const { obtenirOptions, definirOptions, reserverOptions } = require('../controllers/optionsCaisseController');
const { requireAuth, requireRole } = require('../middleware/auth');

router.get('/', requireAuth, obtenirOptions);
router.put('/', requireAuth, requireRole('ADMIN'), definirOptions);
router.post('/reserver', requireAuth, requireRole('ADMIN'), reserverOptions);

module.exports = router;
