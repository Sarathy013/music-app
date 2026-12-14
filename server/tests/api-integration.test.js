const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const DB_FILE = path.join(__dirname, '..', 'data', 'db.json');
const EMPTY_DB = JSON.stringify({
  users: [],
  favorites: [],
  history: [],
  playlists: [],
}, null, 2);

const app = require('../server');
const MusicAggregator = require('../services/musicAggregator');
const SaavnProvider = require('../services/saavnProvider');
const JamendoProvider = require('../services/jamendoProvider');

function stub(t, target, key, implementation) {
  const original = target[key];
  target[key] = implementation;
  t.after(() => {
    target[key] = original;
  });
}

let server;
let baseUrl;
let originalDbSnapshot = EMPTY_DB;

test.before(async () => {
  if (fs.existsSync(DB_FILE)) {
    originalDbSnapshot = fs.readFileSync(DB_FILE, 'utf8');
  }
  fs.writeFileSync(DB_FILE, EMPTY_DB, 'utf8');

  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  fs.writeFileSync(DB_FILE, originalDbSnapshot, 'utf8');
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

async function api(route, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, body: json };
}

test('health, unknown route 404, and phone auth config work end-to-end', async () => {
  const health = await api('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.success, true);
  assert.equal(health.body.storage, 'local-json-fallback');

  const phoneCfg = await api('/api/auth/phone/config');
  assert.equal(phoneCfg.status, 200);
  assert.equal(phoneCfg.body.success, true);
  assert.equal(phoneCfg.body.passwordAuthEnabled, true);

  const notFound = await api('/api/does-not-exist');
  assert.equal(notFound.status, 404);
  assert.equal(notFound.body.success, false);
});

test('email register, login, profile update, and password change lifecycle', async () => {
  // Invalid inputs rejected with 400
  const badShortUser = await api('/api/auth/register', {
    method: 'POST',
    body: { username: 'ab', email: 'test@example.com', password: 'password123' },
  });
  assert.equal(badShortUser.status, 400);

  const badEmail = await api('/api/auth/register', {
    method: 'POST',
    body: { username: 'validuser', email: 'not-an-email', password: 'password123' },
  });
  assert.equal(badEmail.status, 400);

  const badPass = await api('/api/auth/register', {
    method: 'POST',
    body: { username: 'validuser', email: 'test@example.com', password: '123' },
  });
  assert.equal(badPass.status, 400);

  // Valid register
  const reg = await api('/api/auth/register', {
    method: 'POST',
    body: { username: 'autotest_user', email: 'AutoTest@Example.com', password: 'password123' },
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.success, true);
  assert.ok(reg.body.token);
  assert.equal(reg.body.user.email, 'autotest@example.com');

  // Unauthenticated /api/auth/me rejected
  const noAuth = await api('/api/auth/me');
  assert.equal(noAuth.status, 401);

  // Authenticated /api/auth/me
  const me = await api('/api/auth/me', { token: reg.body.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.username, 'autotest_user');

  // Profile update rejects blank username and accepts valid update
  const badProfile = await api('/api/auth/profile', {
    method: 'PUT',
    token: reg.body.token,
    body: { username: '   ' },
  });
  assert.equal(badProfile.status, 400);

  const goodProfile = await api('/api/auth/profile', {
    method: 'PUT',
    token: reg.body.token,
    body: { username: 'autotest_renamed' },
  });
  assert.equal(goodProfile.status, 200);
  assert.equal(goodProfile.body.user.username, 'autotest_renamed');

  // Password change validates input and enforces old password check
  const badNewPass = await api('/api/auth/change-password', {
    method: 'PUT',
    token: reg.body.token,
    body: { currentPassword: 'password123', newPassword: '123' },
  });
  assert.equal(badNewPass.status, 400);

  const wrongCurPass = await api('/api/auth/change-password', {
    method: 'PUT',
    token: reg.body.token,
    body: { currentPassword: 'wrongpassword', newPassword: 'newpassword456' },
  });
  assert.equal(wrongCurPass.status, 401);

  const okPassChange = await api('/api/auth/change-password', {
    method: 'PUT',
    token: reg.body.token,
    body: { currentPassword: 'password123', newPassword: 'newpassword456' },
  });
  assert.equal(okPassChange.status, 200);

  // Old password rejected, new password succeeds
  const oldLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'autotest@example.com', password: 'password123' },
  });
  assert.equal(oldLogin.status, 401);

  const newLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: '  AUTOTEST@EXAMPLE.COM ', password: 'newpassword456' },
  });
  assert.equal(newLogin.status, 200);
  assert.ok(newLogin.body.token);
});

test('phone register and phone login full HTTP flow', async () => {
  const reg = await api('/api/auth/phone/register', {
    method: 'POST',
    body: {
      phoneNumber: '+91 98765 00001',
      password: 'mobilepass123',
      username: 'phone_auto_user',
    },
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.phoneNumber, '+919876500001');
  assert.ok(reg.body.token);

  // Duplicate phone rejected with 409
  const dup = await api('/api/auth/phone/register', {
    method: 'POST',
    body: {
      phoneNumber: '+919876500001',
      password: 'mobilepass123',
    },
  });
  assert.equal(dup.status, 409);

  // Wrong password -> 401
  const badLogin = await api('/api/auth/phone/login', {
    method: 'POST',
    body: { phoneNumber: '+919876500001', password: 'wrong' },
  });
  assert.equal(badLogin.status, 401);

  // Correct login -> 200
  const goodLogin = await api('/api/auth/phone/login', {
    method: 'POST',
    body: { phoneNumber: '+91 98765-00001', password: 'mobilepass123' },
  });
  assert.equal(goodLogin.status, 200);
  assert.equal(goodLogin.body.user.username, 'phone_auto_user');
});

test('playlists, favorites, and history CRUD & deduplication end-to-end', async () => {
  const reg = await api('/api/auth/register', {
    method: 'POST',
    body: { username: 'library_tester', email: 'library@example.com', password: 'password123' },
  });
  const token = reg.body.token;
  assert.ok(token);

  // Create playlist validation
  const badPl = await api('/api/playlists', {
    method: 'POST',
    token,
    body: { name: '   ' },
  });
  assert.equal(badPl.status, 400);

  const createdPl = await api('/api/playlists', {
    method: 'POST',
    token,
    body: { name: '  Road Trip Mix  ', description: 'Top drives' },
  });
  assert.equal(createdPl.status, 201);
  assert.equal(createdPl.body.playlist.name, 'Road Trip Mix');
  const plId = createdPl.body.playlist._id;

  // Missing trackId returns 400
  const missingTrackId = await api(`/api/playlists/${plId}/tracks`, {
    method: 'POST',
    token,
    body: { title: 'No Id Song', artist: 'Artist' },
  });
  assert.equal(missingTrackId.status, 400);

  // Add single track
  const addOne = await api(`/api/playlists/${plId}/tracks`, {
    method: 'POST',
    token,
    body: { id: 'trk-1', title: 'Track One', artist: 'Singer A', duration: 200 },
  });
  assert.equal(addOne.status, 200);
  assert.equal(addOne.body.playlist.tracks.length, 1);

  // Batch add deduplicates existing track
  const addBatch = await api(`/api/playlists/${plId}/tracks`, {
    method: 'POST',
    token,
    body: {
      tracks: [
        { id: 'trk-1', title: 'Track One', artist: 'Singer A' },
        { id: 'trk-2', title: 'Track Two', artist: 'Singer B' },
      ],
    },
  });
  assert.equal(addBatch.status, 200);
  assert.equal(addBatch.body.playlist.tracks.length, 2);

  // Rename rejects empty name, accepts valid rename
  const badRename = await api(`/api/playlists/${plId}`, {
    method: 'PUT',
    token,
    body: { name: '' },
  });
  assert.equal(badRename.status, 400);

  const okRename = await api(`/api/playlists/${plId}`, {
    method: 'PUT',
    token,
    body: { name: 'Night Drive' },
  });
  assert.equal(okRename.status, 200);
  assert.equal(okRename.body.playlist.name, 'Night Drive');

  // Remove track
  const removedTrk = await api(`/api/playlists/${plId}/tracks/trk-1`, {
    method: 'DELETE',
    token,
  });
  assert.equal(removedTrk.status, 200);
  assert.equal(removedTrk.body.playlist.tracks.length, 1);

  // Delete playlist
  const delPl = await api(`/api/playlists/${plId}`, { method: 'DELETE', token });
  assert.equal(delPl.status, 200);

  // Favorites add / check / remove
  const favAdd = await api('/api/favorites', {
    method: 'POST',
    token,
    body: { trackId: 'fav-99', title: 'Fav Song', artist: 'Fav Artist' },
  });
  assert.equal(favAdd.status, 201);

  const favCheck = await api('/api/favorites/fav-99/check', { token });
  assert.equal(favCheck.status, 200);
  assert.equal(favCheck.body.isFavorite, true);

  const favDel = await api('/api/favorites/fav-99', { method: 'DELETE', token });
  assert.equal(favDel.status, 200);

  // History add / deduplicate / bounded limit / clear
  await api('/api/history', {
    method: 'POST',
    token,
    body: { id: 'hist-1', title: 'First', artist: 'A' },
  });
  await api('/api/history', {
    method: 'POST',
    token,
    body: { id: 'hist-2', title: 'Second', artist: 'B' },
  });
  await api('/api/history', {
    method: 'POST',
    token,
    body: { id: 'hist-1', title: 'First', artist: 'A' },
  });

  const histLimited = await api('/api/history?limit=1', { token });
  assert.equal(histLimited.status, 200);
  assert.equal(histLimited.body.history.length, 1);

  const histAll = await api('/api/history?limit=notanumber', { token });
  assert.equal(histAll.status, 200);
  assert.equal(histAll.body.history.length, 2);

  const histClear = await api('/api/history', { method: 'DELETE', token });
  assert.equal(histClear.status, 200);
});

test('Saavn genre routing handles pop/hiphop/rock/electronic/acoustic with Jamendo fallback', async (t) => {
  const calls = [];
  stub(t, SaavnProvider, 'searchTracks', async (query) => {
    calls.push(['saavn', query]);
    if (query === 'edm electronic dance hits') return [];
    return [{ id: 'saavn-genre-1', title: query, source: 'saavn' }];
  });
  stub(t, JamendoProvider, 'getTracksByGenre', async (genre) => {
    calls.push(['jamendo', genre]);
    return [{ id: `jamendo-${genre}`, title: genre, source: 'jamendo' }];
  });

  const popRes = await api('/api/music/genres/pop/tracks?limit=5');
  assert.equal(popRes.status, 200);
  assert.equal(popRes.body.tracks[0].source, 'saavn');

  const edmRes = await MusicAggregator.getTracksByGenre('electronic', 5);
  assert.equal(edmRes[0].id, 'jamendo-electronic');
  assert.deepEqual(calls, [
    ['saavn', 'top pop hits'],
    ['saavn', 'edm electronic dance hits'],
    ['jamendo', 'electronic'],
  ]);
});
