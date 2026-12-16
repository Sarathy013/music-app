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
const jwt = require('jsonwebtoken');
const jwtSecret = require('../config/jwtSecret');
const MusicAggregator = require('../services/musicAggregator');
const SaavnProvider = require('../services/saavnProvider');
const YouTubeProvider = require('../services/youtubeProvider');
const SpotifyProvider = require('../services/spotifyProvider');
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

test('persistent login stays approved across backend restarts with long-lived JWT', async () => {
  const reg = await api('/api/auth/phone/register', {
    method: 'POST',
    body: {
      phoneNumber: '+91 98765 11111',
      password: 'persistpass123',
      username: 'persist_user',
    },
  });
  assert.equal(reg.status, 201);
  const token = reg.body.token;
  const decoded = jwt.verify(token, jwtSecret);
  assert.equal(decoded.username, 'persist_user');
  assert.ok(decoded.exp - decoded.iat >= 365 * 24 * 3600, 'Token lifetime must exceed 1 year');

  // Simulate ephemeral server container restart wiping db.json
  fs.writeFileSync(DB_FILE, EMPTY_DB, 'utf8');

  // Client reopens app with saved JWT -> /api/auth/me restores user & keeps session alive!
  const meAfterRestart = await api('/api/auth/me', { token });
  assert.equal(meAfterRestart.status, 200);
  assert.equal(meAfterRestart.body.success, true);
  assert.equal(meAfterRestart.body.user.username, 'persist_user');
  assert.equal(meAfterRestart.body.user.phoneNumber, '+919876511111');
  assert.ok(meAfterRestart.body.token);

  // Playlists endpoint remains authorized immediately after backend restore
  const plAfterRestart = await api('/api/playlists', { token });
  assert.equal(plAfterRestart.status, 200);
  assert.equal(plAfterRestart.body.success, true);
});

test('playlist importer handles YouTube, Spotify, Sid Sriram queries, curated artists, live playlists & sync', async (t) => {
  // 1. Curated artists lists Sid Sriram first
  const artistsRes = await api('/api/music/curated-artists');
  assert.equal(artistsRes.status, 200);
  assert.equal(artistsRes.body.artists[0].name, 'Sid Sriram');

  // 2. Empty query rejected
  const badImport = await api('/api/music/import-playlist', {
    method: 'POST',
    body: { queryOrUrl: '   ' },
  });
  assert.equal(badImport.status, 400);

  // 3. YouTube playlist URL import
  stub(t, YouTubeProvider, 'getPlaylistTracks', async (url) => {
    assert.ok(url.includes('list=PLtest12345678'));
    return {
      title: 'YT Tamil Hits',
      description: 'Imported from YouTube',
      coverImage: 'https://img.example/yt.jpg',
      source: 'youtube',
      tracks: [{ id: 'yt-1', title: 'Rowdy Baby', artist: 'Dhanush', streamUrl: 'https://cdn.example/1.mp4' }],
    };
  });
  const ytRes = await api('/api/music/import-playlist', {
    method: 'POST',
    body: { queryOrUrl: 'https://www.youtube.com/playlist?list=PLtest12345678' },
  });
  assert.equal(ytRes.status, 200);
  assert.equal(ytRes.body.playlist.source, 'youtube');
  assert.equal(ytRes.body.playlist.tracks[0].title, 'Rowdy Baby');

  // 4. Spotify playlist URL import
  stub(t, SpotifyProvider, 'resolveSpotifyPlaylist', async () => ({
    title: 'Spotify Viral Tamil',
    description: 'Imported from Spotify',
    coverImage: 'https://img.example/sp.jpg',
    source: 'spotify',
    tracks: [{ id: 'sp-1', title: 'Inthandham', artist: 'S.P. Charan', streamUrl: 'https://cdn.example/2.mp4' }],
  }));
  const spRes = await api('/api/music/import-playlist', {
    method: 'POST',
    body: { queryOrUrl: 'https://open.spotify.com/playlist/37i9dQZEVXbLZ52XmnySJg' },
  });
  assert.equal(spRes.status, 200);
  assert.equal(spRes.body.playlist.source, 'spotify');
  assert.equal(spRes.body.playlist.tracks[0].title, 'Inthandham');

  // 5. Sid Sriram Tamil & Telugu query import + auto-sync merge on user playlist
  stub(t, SaavnProvider, 'searchPlaylists', async () => []);
  stub(t, YouTubeProvider, 'searchTracks', async () => []);
  let syncCall = 0;
  stub(t, SaavnProvider, 'searchTracks', async (q, limit, page, lang) => {
    syncCall++;
    if (syncCall <= 2) {
      return [{ id: `sid-${lang}-1`, title: `Srivalli (${lang})`, artist: 'Sid Sriram', language: lang, streamUrl: 'https://cdn.example/s1.mp4' }];
    }
    return [
      { id: `sid-${lang}-1`, title: `Srivalli (${lang})`, artist: 'Sid Sriram', language: lang, streamUrl: 'https://cdn.example/s1.mp4' },
      { id: `sid-${lang}-2`, title: `Ennodu Nee Irundhaal (${lang})`, artist: 'Sid Sriram', language: lang, streamUrl: 'https://cdn.example/s2.mp4' },
    ];
  });

  const qImport = await api('/api/music/import-playlist', {
    method: 'POST',
    body: { queryOrUrl: 'Sid Sriram Tamil Telugu Hits' },
  });
  assert.equal(qImport.status, 200);
  assert.equal(qImport.body.playlist.tracks.length, 2);

  // Create auto-updating user playlist & test /sync
  const reg = await api('/api/auth/register', {
    method: 'POST',
    body: { username: 'sync_tester', email: 'sync@example.com', password: 'password123' },
  });
  const token = reg.body.token;
  const created = await api('/api/playlists', {
    method: 'POST',
    token,
    body: {
      name: 'Sid Sriram Mix',
      sourceType: 'query',
      sourceQuery: 'Sid Sriram Tamil Telugu Hits',
      autoUpdate: true,
    },
  });
  assert.equal(created.status, 201);
  const plId = created.body.playlist._id;

  const bulk45 = Array.from({ length: 45 }, (_, idx) => ({
    id: `bulk-${idx}`,
    trackId: `bulk-${idx}`,
    title: `Large Playlist Song Number ${idx} With Extended Metadata Title`,
    artist: `Sid Sriram & Anirudh Ravichander ${idx}`,
    album: 'Mega Hits Collection Soundtrack Album',
    duration: 215,
    artworkUrl: `https://c.saavncdn.com/000/artwork-image-url-number-${idx}-500x500.jpg`,
    streamUrl: `https://aac.saavncdn.com/000/high-quality-320kbps-audio-stream-${idx}.mp4`,
  }));

  // Creating & batch-adding 45 tracks (~20KB+ payload) must NOT fail with 413 Payload Too Large
  const atomicCreated = await api('/api/playlists', {
    method: 'POST',
    token,
    body: {
      name: 'Large Imported 45 Mix',
      sourceType: 'youtube',
      sourceQuery: 'https://www.youtube.com/playlist?list=PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM',
      autoUpdate: true,
      tracks: bulk45.slice(0, 25),
    },
  });
  assert.equal(atomicCreated.status, 201);
  assert.equal(atomicCreated.body.playlist.tracks.length, 25);

  const batchAddRes = await api(`/api/playlists/${plId}/tracks`, {
    method: 'POST',
    token,
    body: { tracks: [...qImport.body.playlist.tracks, ...bulk45] },
  });
  assert.equal(batchAddRes.status, 200);
  assert.ok(batchAddRes.body.playlist.tracks.length >= 47);

  const syncRes = await api(`/api/playlists/${plId}/sync`, { method: 'POST', token });
  assert.equal(syncRes.status, 200);
  assert.equal(syncRes.body.addedCount, 2);
  assert.ok(syncRes.body.playlist.tracks.length >= 49);

  // 6. Live playlists endpoint returns curated trending playlists
  stub(t, SaavnProvider, 'getPlaylistDetails', async () => ({
    title: 'Trending Today',
    tracks: [{ id: 'tr-1', title: 'Live Hit', artist: 'Artist', streamUrl: 'https://cdn.example/tr.mp4' }],
  }));
  stub(t, SaavnProvider, 'getTrending', async () => [
    { id: 'tr-lang-1', title: 'Top Hit', artist: 'Artist', streamUrl: 'https://cdn.example/lang.mp4' },
  ]);
  const liveRes = await api('/api/music/live-playlists?refresh=1');
  assert.equal(liveRes.status, 200);
  assert.ok(liveRes.body.playlists.length >= 4);
  assert.equal(liveRes.body.playlists[0].autoUpdate, true);
});

test('playlist deduplicate preserves original copies and index-targeted delete removes only that entry', async () => {
  const reg = await api('/api/auth/register', {
    method: 'POST',
    body: { username: 'dedupe_tester', email: 'dedupe@example.com', password: 'password123' },
  });
  const token = reg.body.token;
  const created = await api('/api/playlists', {
    method: 'POST',
    token,
    body: {
      name: 'Duplicate Edge Mix',
      tracks: [
        { id: 't-1', trackId: 't-1', title: 'Arabic Kuthu', artist: 'Anirudh' },
        { id: 't-2', trackId: 't-2', title: 'Butta Bomma', artist: 'Armaan Malik' },
      ],
    },
  });
  assert.equal(created.status, 201);
  const plId = created.body.playlist._id;

  // Inject legacy duplicate entries directly into JSON store (same trackId + remastered title variant)
  const fs = require('fs');
  const dbPath = require('path').join(__dirname, '../data/db.json');
  const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  const targetPl = db.playlists.find((p) => p._id === plId);
  targetPl.tracks.push(
    { trackId: 't-1', title: 'Arabic Kuthu', artist: 'Anirudh', position: 2 },
    { trackId: 't-99', title: 'Arabic Kuthu (Remix)', artist: 'Anirudh', position: 3 }
  );
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2));

  // Verify index-targeted removal only removes the targeted copy, keeping the other identical trackId
  const delOne = await api(`/api/playlists/${plId}/tracks/t-1?index=2`, { method: 'DELETE', token });
  assert.equal(delOne.status, 200);
  assert.equal(delOne.body.playlist.tracks.filter((tr) => tr.trackId === 't-1').length, 1);

  // Deduplicate removes the remaining title variant ('t-99') while preserving originals 't-1' and 't-2'
  const dedupeRes = await api(`/api/playlists/${plId}/deduplicate`, { method: 'POST', token });
  assert.equal(dedupeRes.status, 200);
  assert.equal(dedupeRes.body.removedCount, 1);
  assert.deepEqual(
    dedupeRes.body.playlist.tracks.map((tr) => tr.trackId),
    ['t-1', 't-2']
  );
});
