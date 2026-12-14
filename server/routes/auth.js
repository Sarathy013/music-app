const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const {
  register,
  login,
  googleLogin,
  getPhoneAuthConfig,
  registerPhone,
  loginPhone,
  sendPhoneOtp,
  verifyPhoneOtp,
  getMe,
  updateProfile,
  changePassword,
} = require('../controllers/authController');
const { protect } = require('../middleware/auth');

const isProd = process.env.NODE_ENV === 'production';

const sendOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isProd ? 10 : 50,
  message: { success: false, message: 'Too many OTP requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const verifyOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isProd ? 20 : 100,
  message: { success: false, message: 'Too many verification attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

router.post('/register', register);
router.post('/login', login);
router.post('/google', googleLogin);
router.get('/phone/config', getPhoneAuthConfig);
router.post('/phone/register', registerPhone);
router.post('/phone/login', loginPhone);
router.post('/phone/send-otp', sendOtpLimiter, sendPhoneOtp);
router.post('/phone/verify-otp', verifyOtpLimiter, verifyPhoneOtp);
router.get('/me', protect, getMe);
router.put('/profile', protect, updateProfile);
router.put('/change-password', protect, changePassword);

module.exports = router;
