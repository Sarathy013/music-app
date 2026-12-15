const express = require('express');
const router = express.Router();
const { getLatestAppVersion } = require('../controllers/appController');

router.get('/version', getLatestAppVersion);

module.exports = router;
