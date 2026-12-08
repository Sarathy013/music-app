const test = require('node:test');
const assert = require('node:assert/strict');

const authController = require('../controllers/authController');
const googleAuth = require('../services/googleAuth');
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
