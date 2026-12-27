'use strict';
const express = require('express');
const controller = require('../controllers/notificationController');
const { verifyToken } = require('../middleware/auth');
const router = express.Router();
router.use(verifyToken);
router.get('/', controller.listNotifications);
router.patch('/:id/read', controller.markRead);
module.exports = router;
