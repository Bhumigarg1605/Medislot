'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const controller = require('../controllers/authController');
const { verifyToken, currentUser } = require('../middleware/auth');

const router = express.Router();
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many authentication attempts. Try again later.' } });
const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many password reset attempts. Try again later.' } });

router.post('/patient/register', authLimiter, controller.registerPatient);
router.post('/patient/login', authLimiter, controller.loginPatient);
router.post('/doctor/login', authLimiter, controller.loginDoctor);
router.post('/admin/login', authLimiter, controller.loginAdmin);
router.post('/forgot-password', resetLimiter, controller.forgotPassword);
router.post('/reset-password', resetLimiter, controller.resetPassword);
router.get('/me', verifyToken, currentUser);

module.exports = router;
