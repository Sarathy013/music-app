const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const axios = require('axios');

const app = require('../server');
const { sanitize } = require('../services/assistantService');

let server;
let baseUrl;
const saved = { a: process.env.ANTHROPIC_API_KEY, g: process.env.GEMINI_API_KEY };

test.before(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GEMINI_API_KEY;
  await new Promise((resolve) => {
    server = http.createServer(app).listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (saved.a) process.env.ANTHROPIC_API_KEY = saved.a;
  if (saved.g) process.env.GEMINI_API_KEY = saved.g;
  await new Promise((resolve) => server.close(resolve));
});

const post = (body) => fetch(`${baseUrl}/api/assistant`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
}).then(async (res) => ({ status: res.status, body: await res.json() }));

test('reports not configured without an API key', async () => {
  const res = await post({ message: 'play something' });
  assert.equal(res.status, 200);
  assert.equal(res.body.configured, false);
});

test('rejects empty and oversized messages', async () => {
  assert.equal((await post({ message: '' })).status, 400);
  assert.equal((await post({ message: 'x'.repeat(401) })).status, 400);
});

test('sanitize drops unknown actions and fields and clamps counts', () => {
  const out = sanitize({
    reply: 'ok',
    actions: [
      { type: 'delete_account' },
      { type: '__proto__' },
      { type: 'create_playlist', name: 'Mix', count: 5000, evil: 'x' },
    ],
  });
  assert.deepEqual(out.actions, [{ type: 'create_playlist', name: 'Mix', count: 100 }]);
});

for (const [envName, responseFor] of [
  ['GEMINI_API_KEY', (text) => ({ candidates: [{ content: { parts: [{ text }] } }] })],
  ['ANTHROPIC_API_KEY', (text) => ({ content: [{ type: 'text', text }] })],
]) {
  test(`returns validated actions using ${envName} (provider call mocked)`, async (t) => {
    const original = axios.post;
    process.env[envName] = 'test-key';
    let sent;
    axios.post = async (url, body) => {
      sent = { url, body };
      return { data: responseFor('```json\n{"reply":"Sure","actions":[{"type":"play","query":"anirudh","language":"tamil"}]}\n```') };
    };
    t.after(() => {
      axios.post = original;
      delete process.env[envName];
    });
    const res = await post({ message: 'night drive songs', history: [{ role: 'assistant', text: 'hi' }] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.actions, [{ type: 'play', query: 'anirudh', language: 'tamil' }]);
    assert.ok(sent.url.startsWith('https://'));
    assert.ok(!JSON.stringify(sent.body).includes('"assistant"') || envName === 'GEMINI_API_KEY');
  });
}
