const express = require('express');
const router = express.Router();
const { obtenirOptions, definirOptions } = require('../controllers/optionsCaisseController');
const { requireAuth, requireRole } = require('../middleware/auth');

router.get('/', requireAuth, obtenirOptions);
router.put('/', requireAuth, requireRole('ADMIN'), definirOptions);

module.exports = router;
