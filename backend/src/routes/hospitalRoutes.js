'use strict';
const express = require('express');
const controller = require('../controllers/hospitalController');
const router = express.Router();
router.get('/', controller.listByCity);
router.get('/nearby', controller.nearby);
router.get('/:id', controller.details);
module.exports = router;
