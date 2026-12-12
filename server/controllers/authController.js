const crypto = require('node:crypto');
const User = require('../models/User');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { isDbConnected } = require('../config/database');
const store = require('../data/store');
const JWT_SECRET = require('../config/jwtSecret');
const googleAuth = require('../services/googleAuth');
const phoneVerification = require('../services/phoneVerification');

const signToken = (id) =>
  jwt.sign({ id }, JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });

const serializeUser = (user) => ({
  id: user._id,
  username: user.username,
  email: user.authProvider === 'phone' ? null : user.email,
  phoneNumber: user.phoneNumber || null,
  profilePicture: user.profilePicture || null,
  authProvider: user.authProvider || 'local',
});

const isValidPhoneNumber = (phoneNumber) =>
  typeof phoneNumber === 'string' && /^\+[1-9]\d{7,14}$/.test(phoneNumber);

async function findOrCreatePhoneUser(phoneNumber) {
  if (!isDbConnected()) return store.findOrCreatePhoneUser(phoneNumber);

  let user = await User.findOne({ phoneNumber });
  if (user) return user;

  const createUsername = () => `listener_${crypto.randomBytes(4).toString('hex')}`;
  let username = createUsername();
  while (await User.findOne({ username })) {
    username = createUsername();
  }

  try {
    return await User.create({
      username,
      email: `phone_${crypto.randomBytes(16).toString('hex')}@phone.vibestream.invalid`,
      phoneNumber,
      authProvider: 'phone',
    });
  } catch (error) {
    if (error.code === 11000) {
      user = await User.findOne({ phoneNumber });
      if (user) return user;
    }
    throw error;
  }
}

// POST /api/auth/register
exports.register = async (req, res, next) => {
  try {
    const { username, email, password } = req.body;
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    if (!username || !normalizedEmail || !password) {
      return res.status(400).json({ success: false, message: 'Please provide username, email and password.' });
    }

    if (isDbConnected()) {
      const user = await User.create({ username, email: normalizedEmail, password });
      const token = signToken(user._id);
      return res.status(201).json({
        success: true,
        token,
        user: serializeUser(user),
      });
    }

    const user = await store.createUser({ username, email: normalizedEmail, password });
    const token = signToken(user._id);
    return res.status(201).json({
      success: true,
      token,
      user: serializeUser(user),
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// POST /api/auth/login
exports.login = async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    if (!normalizedEmail || typeof password !== 'string' || !password) {
      return res.status(400).json({ success: false, message: 'Please provide email and password.' });
    }

    if (isDbConnected()) {
      const user = await User.findOne({ email: normalizedEmail }).select('+password');
      if (!user || !(await user.comparePassword(password))) {
        return res.status(401).json({ success: false, message: 'Invalid email or password.' });
      }

      const token = signToken(user._id);
      return res.json({
        success: true,
        token,
        user: serializeUser(user),
      });
    }

    const user = await store.findUserByEmail(normalizedEmail);
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ success: false, message: 'Invalid email or password.' });
    }

    const token = signToken(user._id);
    return res.json({
      success: true,
      token,
      user: serializeUser(user),
    });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/google
exports.googleLogin = async (req, res, next) => {
  try {
    const { idToken } = req.body || {};
    if (typeof idToken !== 'string' || !idToken) {
      return res.status(400).json({ success: false, message: 'Google ID token is required.' });
    }

    let identity;
    try {
      identity = await googleAuth.verifyGoogleIdToken(idToken);
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ success: false, message: error.message });
      }
      return next(error);
    }

    if (isDbConnected()) {
      let user = await User.findOne({ googleId: identity.googleId });
      if (!user) user = await User.findOne({ email: identity.email });

      if (user) {
        if (user.googleId && user.googleId !== identity.googleId) {
          return res.status(409).json({ success: false, message: 'This email is linked to another Google account.' });
        }
        let updated = false;
        if (!user.googleId) {
          user.googleId = identity.googleId;
          updated = true;
        }
        if (identity.picture && user.profilePicture !== identity.picture) {
          user.profilePicture = identity.picture;
          updated = true;
        }
        if (user.authProvider !== 'google') {
          user.authProvider = 'google';
          updated = true;
        }
        if (updated) await user.save();
      } else {
        let baseUsername = identity.name.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 20);
        if (baseUsername.length < 3) baseUsername = `${identity.email.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16)}_user`;
        if (baseUsername.length < 3) baseUsername = 'Google_User';
        let username = baseUsername;
        let counter = 1;
        while (await User.findOne({ username })) {
          username = `${baseUsername}_${counter++}`;
        }

        user = await User.create({
          username,
          email: identity.email,
          googleId: identity.googleId,
          authProvider: 'google',
          profilePicture: identity.picture,
        });
      }

      const token = signToken(user._id);
      return res.json({
        success: true,
        token,
        user: serializeUser(user),
      });
    }

    // In-memory fallback
    const user = await store.findOrCreateGoogleUser(identity);

    const token = signToken(user._id);
    return res.json({
      success: true,
      token,
      user: serializeUser(user),
    });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/phone/send-otp
exports.sendPhoneOtp = async (req, res, next) => {
  const { phoneNumber } = req.body || {};
  if (!isValidPhoneNumber(phoneNumber)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid phone number in international format, such as +14155552671.',
    });
  }

  try {
    await phoneVerification.sendCode(phoneNumber);
    return res.json({ success: true, message: 'Verification code sent by SMS.' });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    return next(error);
  }
};

// POST /api/auth/phone/verify-otp
exports.verifyPhoneOtp = async (req, res, next) => {
  const { phoneNumber, code } = req.body || {};
  if (!isValidPhoneNumber(phoneNumber) || typeof code !== 'string' || !/^\d{4,10}$/.test(code)) {
    return res.status(400).json({ success: false, message: 'Enter a valid phone number and verification code.' });
  }

  try {
    const approved = await phoneVerification.verifyCode(phoneNumber, code);
    if (!approved) {
      return res.status(401).json({ success: false, message: 'The verification code is invalid or expired.' });
    }

    const user = await findOrCreatePhoneUser(phoneNumber);
    return res.json({
      success: true,
      token: signToken(user._id),
      user: serializeUser(user),
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    return next(error);
  }
};

// GET /api/auth/me
exports.getMe = async (req, res, next) => {
  try {
    if (isDbConnected()) {
      const user = await User.findById(req.user._id);
      if (!user) return res.status(404).json({ success: false, message: 'Account no longer exists.' });
      return res.json({ success: true, user: serializeUser(user) });
    }

    const user = await store.findUserById(req.user._id);
    if (!user) return res.status(404).json({ success: false, message: 'Account no longer exists.' });
    res.json({ success: true, user: serializeUser(user) });
  } catch (err) {
    next(err);
  }
};

// PUT /api/auth/profile
exports.updateProfile = async (req, res, next) => {
  try {
    const { username, profilePicture } = req.body;

    if (isDbConnected()) {
      const user = await User.findByIdAndUpdate(
        req.user._id,
        { username, profilePicture },
        { new: true, runValidators: true }
      );
      if (!user) return res.status(404).json({ success: false, message: 'Account no longer exists.' });
      return res.json({ success: true, user: serializeUser(user) });
    }

    const user = await store.updateUser(req.user._id, { username, profilePicture });
    res.json({ success: true, user: serializeUser(user) });
  } catch (err) {
    next(err);
  }
};

// PUT /api/auth/change-password
exports.changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (isDbConnected()) {
      const user = await User.findById(req.user._id).select('+password');
      if (!(await user.comparePassword(currentPassword))) {
        return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
      }
      user.password = newPassword;
      await user.save();
      const token = signToken(user._id);
      return res.json({ success: true, token, message: 'Password updated successfully.' });
    }

    await store.changePassword(req.user._id, currentPassword, newPassword);
    const token = signToken(req.user._id);
    res.json({ success: true, token, message: 'Password updated successfully.' });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    next(err);
  }
};
