const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

const authController = require('../controllers/authController');
const googleAuth = require('../services/googleAuth');
const phoneVerification = require('../services/phoneVerification');
const store = require('../data/store');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const jwtSecret = require('../config/jwtSecret');

function stub(t, target, key, implementation) {
  const original = target[key];
  target[key] = implementation;
  t.after(() => {
    target[key] = original;
  });
}

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test('email login trims and lowercases the email before lookup', async (t) => {
  let queriedEmail;
  stub(t, store, 'findUserByEmail', async (email) => {
    queriedEmail = email;
    return {
      _id: 'login-user-id',
      username: 'login-user',
      email,
      password: 'stored-hash',
      profilePicture: null,
    };
  });
  stub(t, bcrypt, 'compare', async (password, hash) => password === 'password123' && hash === 'stored-hash');

  const res = responseRecorder();
  await authController.login({
    body: { email: '  Listener@Example.com  ', password: 'password123' },
  }, res, assert.fail);

  assert.equal(queriedEmail, 'listener@example.com');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.user.email, 'listener@example.com');
});

test('phone OTP requests require international phone formatting', async (t) => {
  let sendCalls = 0;
  stub(t, phoneVerification, 'sendCode', async () => { sendCalls++; });

  const invalidRes = responseRecorder();
  await authController.sendPhoneOtp({ body: { phoneNumber: '5551234' } }, invalidRes, assert.fail);
  assert.equal(invalidRes.statusCode, 400);
  assert.equal(sendCalls, 0);

  const validRes = responseRecorder();
  await authController.sendPhoneOtp({ body: { phoneNumber: '+14155552671' } }, validRes, assert.fail);
  assert.equal(validRes.statusCode, 200);
  assert.equal(sendCalls, 1);
});

test('verified phone OTP creates a phone account and returns a JWT', async (t) => {
  stub(t, phoneVerification, 'verifyCode', async (phoneNumber, code) => {
    assert.equal(phoneNumber, '+14155552671');
    assert.equal(code, '123456');
    return true;
  });
  stub(t, store, 'findOrCreatePhoneUser', async (phoneNumber) => ({
    _id: 'phone-user-id',
    username: 'listener_552671',
    email: 'phone_14155552671@phone.vibestream.invalid',
    phoneNumber,
    authProvider: 'phone',
    profilePicture: null,
  }));

  const res = responseRecorder();
  await authController.verifyPhoneOtp({
    body: { phoneNumber: '+14155552671', code: '123456' },
  }, res, assert.fail);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.user.email, null);
  assert.equal(res.body.user.phoneNumber, '+14155552671');
  assert.equal(res.body.user.authProvider, 'phone');
  assert.equal(jwt.verify(res.body.token, jwtSecret).id, 'phone-user-id');
});

test('incorrect phone OTP does not create an account', async (t) => {
  stub(t, phoneVerification, 'verifyCode', async () => false);
  stub(t, store, 'findOrCreatePhoneUser', async () => assert.fail('User must not be created'));

  const res = responseRecorder();
  await authController.verifyPhoneOtp({
    body: { phoneNumber: '+14155552671', code: '000000' },
  }, res, assert.fail);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.success, false);
});

test('phone verification uses the configured Twilio Verify endpoints', async (t) => {
  const envKeys = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_VERIFY_SERVICE_SID'];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  t.after(() => {
    envKeys.forEach((key) => {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    });
  });
  process.env.TWILIO_ACCOUNT_SID = 'AC00000000000000000000000000000000';
  process.env.TWILIO_AUTH_TOKEN = 'test-auth-token';
  process.env.TWILIO_VERIFY_SERVICE_SID = 'VA00000000000000000000000000000000';

  const requests = [];
  stub(t, axios, 'post', async (url, body, options) => {
    requests.push({ url, body: body.toString(), options });
    return { data: { status: url.endsWith('/VerificationCheck') ? 'approved' : 'pending' } };
  });

  await phoneVerification.sendCode('+14155552671');
  assert.equal(await phoneVerification.verifyCode('+14155552671', '123456'), true);

  assert.match(requests[0].url, /\/Verifications$/);
  assert.match(requests[0].body, /To=%2B14155552671/);
  assert.match(requests[1].url, /\/VerificationCheck$/);
  assert.match(requests[1].body, /Code=123456/);
  assert.equal(requests[0].options.auth.username, process.env.TWILIO_ACCOUNT_SID);
  assert.equal(requests[0].options.auth.password, process.env.TWILIO_AUTH_TOKEN);
});

test('registration normalizes email before storing the account', async (t) => {
  let createdUser;
  stub(t, store, 'createUser', async (user) => {
    createdUser = user;
    return { _id: 'registered-user-id', ...user, profilePicture: null };
  });

  const res = responseRecorder();
  await authController.register({
    body: { username: 'listener', email: '  Listener@Example.com  ', password: 'password123' },
  }, res, assert.fail);

  assert.equal(createdUser.email, 'listener@example.com');
  assert.equal(res.statusCode, 201);
});

test('Google login rejects caller-supplied identity without an ID token', async (t) => {
  let verificationCalls = 0;
  stub(t, googleAuth, 'verifyGoogleIdToken', async () => {
    verificationCalls++;
    return null;
  });

  const res = responseRecorder();
  await authController.googleLogin({
    body: { email: 'victim@example.com', googleId: 'forged-id' },
  }, res, assert.fail);

  assert.equal(res.statusCode, 400);
  assert.equal(verificationCalls, 0);
});

test('Google login creates the account from verified token claims, not request fields', async (t) => {
  const verifiedIdentity = {
    googleId: 'google-subject-123',
    email: 'verified@example.com',
    name: 'Verified User',
    picture: 'https://lh3.googleusercontent.com/profile.png',
  };
  let createdIdentity;
  stub(t, googleAuth, 'verifyGoogleIdToken', async (idToken) => {
    assert.equal(idToken, 'verified-id-token');
    return verifiedIdentity;
  });
  stub(t, store, 'findOrCreateGoogleUser', async (identity) => {
    createdIdentity = identity;
    return {
      _id: 'verified-user-id',
      username: 'Verified_User',
      email: identity.email,
      profilePicture: identity.picture,
    };
  });

  const res = responseRecorder();
  await authController.googleLogin({
    body: {
      idToken: 'verified-id-token',
      email: 'attacker@example.com',
      name: 'Attacker',
      googleId: 'forged-subject',
      picture: 'https://attacker.example/avatar.png',
    },
  }, res, assert.fail);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(createdIdentity, verifiedIdentity);
  assert.equal(res.body.user.email, verifiedIdentity.email);
  assert.equal(jwt.verify(res.body.token, jwtSecret).id, 'verified-user-id');
});

test('Google login fails closed when token verification reports an error', async (t) => {
  const verificationError = new Error('Google ID token is invalid or expired.');
  verificationError.statusCode = 401;
  stub(t, googleAuth, 'verifyGoogleIdToken', async () => {
    throw verificationError;
  });

  const res = responseRecorder();
  await authController.googleLogin({ body: { idToken: 'invalid-token' } }, res, assert.fail);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.success, false);
});
