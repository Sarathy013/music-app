const crypto = require('node:crypto');
const User = require('../models/User');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { isDbConnected } = require('../config/database');
const store = require('../data/store');
const JWT_SECRET = require('../config/jwtSecret');
const googleAuth = require('../services/googleAuth');
const phoneVerification = require('../services/phoneVerification');

const signToken = (userOrId) => {
  const payload = typeof userOrId === 'object' && userOrId !== null
    ? {
        id: userOrId._id || userOrId.id,
        username: userOrId.username,
        email: userOrId.authProvider === 'phone' ? null : (userOrId.email || null),
        phoneNumber: userOrId.phoneNumber || null,
        authProvider: userOrId.authProvider || 'local',
        profilePicture: userOrId.profilePicture || null,
      }
    : { id: userOrId };
  const expiresIn = process.env.JWT_EXPIRES_IN && process.env.JWT_EXPIRES_IN !== '7d'
    ? process.env.JWT_EXPIRES_IN
    : '3650d';
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
};

const serializeUser = (user) => ({
  id: user._id,
  username: user.username,
  email: user.authProvider === 'phone' ? null : user.email,
  phoneNumber: user.phoneNumber || null,
  profilePicture: user.profilePicture || null,
  authProvider: user.authProvider || 'local',
});

const normalizePhoneNumber = (phoneNumber) =>
  typeof phoneNumber === 'string' ? phoneNumber.trim().replace(/[\s()-]/g, '') : '';

const isValidPhoneNumber = (phoneNumber) =>
  typeof phoneNumber === 'string' && /^\+[1-9]\d{6,14}$/.test(phoneNumber);

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function isUsernameTaken(username) {
  if (!isDbConnected()) return store.isUsernameTaken(username);
  const existing = await User.findOne({
    username: { $regex: `^${escapeRegex(username)}$`, $options: 'i' },
  });
  return Boolean(existing);
}

async function findOrCreatePhoneUser(phoneNumber, preferredUsername) {
  if (!isDbConnected()) return store.findOrCreatePhoneUser(phoneNumber, preferredUsername);

  let user = await User.findOne({ phoneNumber });
  if (user) return user;

  let username = typeof preferredUsername === 'string' ? preferredUsername.trim() : '';
  if (!username) {
    const createUsername = () => `listener_${crypto.randomBytes(4).toString('hex')}`;
    username = createUsername();
    while (await User.findOne({ username })) {
      username = createUsername();
    }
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
      if (error.keyPattern?.username || error.keyValue?.username) {
        const conflict = new Error('Username is already taken. Please choose another one.');
        conflict.statusCode = 409;
        throw conflict;
      }
    }
    throw error;
  }
}

// POST /api/auth/register
exports.register = async (req, res, next) => {
  try {
    const { username, email, password } = req.body || {};
    const trimmedUsername = typeof username === 'string' ? username.trim() : '';
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    if (!trimmedUsername || !normalizedEmail || !password) {
      return res.status(400).json({ success: false, message: 'Please provide username, email and password.' });
    }
    if (trimmedUsername.length < 3 || trimmedUsername.length > 30) {
      return res.status(400).json({ success: false, message: 'Username must be between 3 and 30 characters.' });
    }
    if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters.' });
    }

    if (isDbConnected()) {
      const user = await User.create({ username: trimmedUsername, email: normalizedEmail, password });
      const token = signToken(user);
      return res.status(201).json({
        success: true,
        token,
        user: serializeUser(user),
      });
    }

    const user = await store.createUser({ username: trimmedUsername, email: normalizedEmail, password });
    const token = signToken(user);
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

      const token = signToken(user);
      return res.json({
        success: true,
        token,
        user: serializeUser(user),
      });
    }

    const user = await store.findUserByEmail(normalizedEmail);
    if (!user || !user.password || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ success: false, message: 'Invalid email or password.' });
    }

    const token = signToken(user);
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

      const token = signToken(user);
      return res.json({
        success: true,
        token,
        user: serializeUser(user),
      });
    }

    // In-memory fallback
    const user = await store.findOrCreateGoogleUser(identity);

    const token = signToken(user);
    return res.json({
      success: true,
      token,
      user: serializeUser(user),
    });
  } catch (err) {
    next(err);
  }
};

// GET /api/auth/phone/config
exports.getPhoneAuthConfig = (req, res) => {
  return res.json({
    success: true,
    passwordAuthEnabled: true,
    smsOtpEnabled: phoneVerification.isConfigured(),
  });
};

// POST /api/auth/phone/register
exports.registerPhone = async (req, res, next) => {
  const phoneNumber = normalizePhoneNumber(req.body?.phoneNumber);
  const password = req.body?.password;
  const rawUsername = req.body?.username;
  const preferredUsername = typeof rawUsername === 'string' ? rawUsername.trim() : '';

  if (!isValidPhoneNumber(phoneNumber)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid phone number with country code, such as +14155552671.',
    });
  }

  if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
    return res.status(400).json({
      success: false,
      message: 'Password must be at least 6 characters.',
    });
  }

  if (preferredUsername && (preferredUsername.length < 3 || preferredUsername.length > 30)) {
    return res.status(400).json({
      success: false,
      message: 'Username must be between 3 and 30 characters.',
    });
  }

  try {
    if (isDbConnected()) {
      const existingPhone = await User.findOne({ phoneNumber });
      if (existingPhone) {
        return res.status(409).json({
          success: false,
          message: 'This mobile number is already registered. Please log in.',
        });
      }

      if (preferredUsername && (await isUsernameTaken(preferredUsername))) {
        return res.status(409).json({
          success: false,
          message: 'Username is already taken. Please choose another one.',
        });
      }

      let username = preferredUsername;
      if (!username) {
        const createUsername = () => `listener_${crypto.randomBytes(4).toString('hex')}`;
        username = createUsername();
        while (await User.findOne({ username })) {
          username = createUsername();
        }
      }

      const user = await User.create({
        username,
        email: `phone_${crypto.randomBytes(16).toString('hex')}@phone.vibestream.invalid`,
        phoneNumber,
        password,
        authProvider: 'phone',
      });

      return res.status(201).json({
        success: true,
        token: signToken(user),
        user: serializeUser(user),
      });
    }

    const user = await store.createPhoneUser({
      phoneNumber,
      password,
      username: preferredUsername,
    });

    return res.status(201).json({
      success: true,
      token: signToken(user),
      user: serializeUser(user),
    });
  } catch (err) {
    if (err.code === 11000) {
      if (err.keyPattern?.phoneNumber || err.keyValue?.phoneNumber) {
        return res.status(409).json({
          success: false,
          message: 'This mobile number is already registered. Please log in.',
        });
      }
      if (err.keyPattern?.username || err.keyValue?.username) {
        return res.status(409).json({
          success: false,
          message: 'Username is already taken. Please choose another one.',
        });
      }
    }
    if (err.status || err.statusCode) {
      return res.status(err.status || err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// POST /api/auth/phone/login
exports.loginPhone = async (req, res, next) => {
  const phoneNumber = normalizePhoneNumber(req.body?.phoneNumber);
  const password = req.body?.password;

  if (!isValidPhoneNumber(phoneNumber)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid phone number with country code, such as +14155552671.',
    });
  }

  if (typeof password !== 'string' || !password) {
    return res.status(400).json({
      success: false,
      message: 'Please provide your mobile number and password.',
    });
  }

  try {
    if (isDbConnected()) {
      const user = await User.findOne({ phoneNumber }).select('+password');
      if (!user || !(await user.comparePassword(password))) {
        return res.status(401).json({
          success: false,
          message: 'Invalid mobile number or password.',
        });
      }

      return res.json({
        success: true,
        token: signToken(user),
        user: serializeUser(user),
      });
    }

    const user = await store.findUserByPhone(phoneNumber);
    if (!user || !user.password || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({
        success: false,
        message: 'Invalid mobile number or password.',
      });
    }

    return res.json({
      success: true,
      token: signToken(user),
      user: serializeUser(user),
    });
  } catch (err) {
    return next(err);
  }
};

// POST /api/auth/phone/send-otp
exports.sendPhoneOtp = async (req, res, next) => {
  const phoneNumber = normalizePhoneNumber(req.body?.phoneNumber);
  if (!isValidPhoneNumber(phoneNumber)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid phone number with country code, such as +14155552671.',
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
  const phoneNumber = normalizePhoneNumber(req.body?.phoneNumber);
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  const rawUsername = req.body?.username;
  const preferredUsername = typeof rawUsername === 'string' ? rawUsername.trim() : '';

  if (!isValidPhoneNumber(phoneNumber) || !/^\d{4,10}$/.test(code)) {
    return res.status(400).json({ success: false, message: 'Enter a valid phone number and verification code.' });
  }

  if (preferredUsername && (preferredUsername.length < 3 || preferredUsername.length > 30)) {
    return res.status(400).json({ success: false, message: 'Username must be between 3 and 30 characters.' });
  }

  try {
    if (preferredUsername) {
      const existingPhoneUser = isDbConnected()
        ? await User.findOne({ phoneNumber })
        : await store.findUserByPhone(phoneNumber);
      if (!existingPhoneUser && (await isUsernameTaken(preferredUsername))) {
        return res.status(409).json({ success: false, message: 'Username is already taken. Please choose another one.' });
      }
    }

    const approved = await phoneVerification.verifyCode(phoneNumber, code);
    if (!approved) {
      return res.status(401).json({ success: false, message: 'The verification code is invalid or expired.' });
    }

    const user = await findOrCreatePhoneUser(phoneNumber, preferredUsername);
    return res.json({
      success: true,
      token: signToken(user),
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
      return res.json({ success: true, user: serializeUser(user), token: signToken(user) });
    }

    const user = await store.findUserById(req.user._id);
    if (!user) return res.status(404).json({ success: false, message: 'Account no longer exists.' });
    res.json({ success: true, user: serializeUser(user), token: signToken(user) });
  } catch (err) {
    next(err);
  }
};

// PUT /api/auth/profile
exports.updateProfile = async (req, res, next) => {
  try {
    const { username, profilePicture } = req.body || {};
    const updates = {};

    if (username !== undefined) {
      const trimmedUsername = typeof username === 'string' ? username.trim() : '';
      if (trimmedUsername.length < 3 || trimmedUsername.length > 30) {
        return res.status(400).json({ success: false, message: 'Username must be between 3 and 30 characters.' });
      }
      if (!isDbConnected()) {
        const existing = await store.findUserById(req.user._id);
        if (!existing) return res.status(404).json({ success: false, message: 'Account no longer exists.' });
        if (
          trimmedUsername.toLowerCase() !== existing.username.toLowerCase() &&
          await store.isUsernameTaken(trimmedUsername)
        ) {
          return res.status(409).json({ success: false, message: 'Username is already taken. Please choose another one.' });
        }
      }
      updates.username = trimmedUsername;
    }
    if (profilePicture !== undefined) {
      updates.profilePicture = profilePicture;
    }

    if (isDbConnected()) {
      const user = await User.findByIdAndUpdate(
        req.user._id,
        updates,
        { new: true, runValidators: true }
      );
      if (!user) return res.status(404).json({ success: false, message: 'Account no longer exists.' });
      return res.json({ success: true, user: serializeUser(user), token: signToken(user) });
    }

    const user = await store.updateUser(req.user._id, updates);
    res.json({ success: true, user: serializeUser(user), token: signToken(user) });
  } catch (err) {
    next(err);
  }
};

// PUT /api/auth/change-password
exports.changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};

    if (typeof currentPassword !== 'string' || !currentPassword) {
      return res.status(400).json({ success: false, message: 'Current password is required.' });
    }
    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });
    }

    if (isDbConnected()) {
      const user = await User.findById(req.user._id).select('+password');
      if (!user) {
        return res.status(404).json({ success: false, message: 'Account no longer exists.' });
      }
      if (!user.password || !(await user.comparePassword(currentPassword))) {
        return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
      }
      user.password = newPassword;
      await user.save();
      const token = signToken(user);
      return res.json({ success: true, token, message: 'Password updated successfully.' });
    }

    const updatedUser = await store.changePassword(req.user._id, currentPassword, newPassword);
    const token = signToken(updatedUser);
    res.json({ success: true, token, message: 'Password updated successfully.' });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    next(err);
  }
};
