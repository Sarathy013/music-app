const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const axios = require('axios');

const app = require('../server');
const {
  compareSemver,
  parseReleaseTag,
  parseReleasePayload,
  parseAtomReleaseXml,
  __resetCache,
} = require('../controllers/appController');

let server;
let baseUrl;

test.before(async () => {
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
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('compareSemver & parseReleaseTag handle multi-digit APK release tags', () => {
  assert.deepEqual(parseReleaseTag('v2.2.9-apk-41'), { version: '2.2.9', buildNumber: 41 });
  assert.deepEqual(parseReleaseTag('v2.10.0'), { version: '2.10.0', buildNumber: null });
  assert.equal(compareSemver('2.2.9', '2.2.8'), 1);
  assert.equal(compareSemver('2.2.10', '2.2.9'), 1);
  assert.equal(compareSemver('2.2.8', '2.2.8'), 0);
  assert.equal(compareSemver('2.2.7', '2.2.8'), -1);
});

test('parseReleasePayload extracts APK download URL, size, and changelog bullets', () => {
  const parsed = parseReleasePayload({
    tag_name: 'v2.2.9-apk-41',
    name: 'VibeStream v2.2.9 Standalone APK (build 41)',
    html_url: 'https://github.com/Sarathy013/music-app/releases/tag/v2.2.9-apk-41',
    published_at: '2026-12-15T14:00:00Z',
    body: '### Title\n- **Play Store Updates**: Direct online updates\n- **Bluetooth Fix**: Reliable AVRCP skip',
    assets: [
      {
        name: 'VibeStream.apk',
        browser_download_url: 'https://github.com/Sarathy013/music-app/releases/download/v2.2.9-apk-41/VibeStream.apk',
        size: 113023510,
      },
    ],
  });

  assert.equal(parsed.latestVersion, '2.2.9');
  assert.equal(parsed.buildNumber, 41);
  assert.equal(parsed.sizeBytes, 113023510);
  assert.equal(
    parsed.downloadUrl,
    'https://github.com/Sarathy013/music-app/releases/download/v2.2.9-apk-41/VibeStream.apk'
  );
  assert.deepEqual(parsed.releaseNotes, [
    'Play Store Updates: Direct online updates',
    'Bluetooth Fix: Reliable AVRCP skip',
  ]);
});

test('GET /api/app/version compares client version against cached GitHub release and falls back safely', async (t) => {
  __resetCache();
  const originalGet = axios.get;
  t.after(() => {
    axios.get = originalGet;
    __resetCache();
  });

  axios.get = async () => ({
    data: {
      tag_name: 'v2.2.9-apk-41',
      name: 'VibeStream v2.2.9 Standalone APK',
      html_url: 'https://github.com/Sarathy013/music-app/releases/tag/v2.2.9-apk-41',
      body: '- **Online Updater**: In-app APK download and install',
      assets: [
        {
          name: 'VibeStream.apk',
          browser_download_url: 'https://github.com/Sarathy013/music-app/releases/download/v2.2.9-apk-41/VibeStream.apk',
          size: 113000000,
        },
      ],
    },
  });

  const olderRes = await fetch(`${baseUrl}/api/app/version?currentVersion=2.2.8`);
  const olderBody = await olderRes.json();
  assert.equal(olderRes.status, 200);
  assert.equal(olderBody.success, true);
  assert.equal(olderBody.updateAvailable, true);
  assert.equal(olderBody.latestVersion, '2.2.9');

  const currentRes = await fetch(`${baseUrl}/api/app/version?currentVersion=2.2.9`);
  const currentBody = await currentRes.json();
  assert.equal(currentRes.status, 200);
  assert.equal(currentBody.updateAvailable, false);

  __resetCache();
  axios.get = async (url) => {
    if (String(url).includes('releases.atom')) {
      return {
        data: `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/1428278792/v2.2.9-apk-41</id>
    <updated>2026-12-15T14:24:09Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/Sarathy013/music-app/releases/tag/v2.2.9-apk-41"/>
    <title>VibeStream v2.2.9 Standalone APK (build 41)</title>
    <content type="html">&lt;ul&gt;&lt;li&gt;&lt;p&gt;&lt;strong&gt;Atom Fallback&lt;/strong&gt;: Zero rate limits&lt;/p&gt;&lt;/li&gt;&lt;/ul&gt;</content>
  </entry>
</feed>`,
      };
    }
    throw new Error('api rate limit');
  };
  const originalHead = axios.head;
  t.after(() => {
    axios.head = originalHead;
  });
  axios.head = async () => ({ headers: { 'content-length': '113064806' } });

  const atomRes = await fetch(`${baseUrl}/api/app/version?currentVersion=2.2.8`);
  const atomBody = await atomRes.json();
  assert.equal(atomRes.status, 200);
  assert.equal(atomBody.fallback, false);
  assert.equal(atomBody.latestVersion, '2.2.9');
  assert.equal(atomBody.updateAvailable, true);
  assert.equal(atomBody.sizeBytes, 113064806);
  assert.equal(parseAtomReleaseXml(null), null);

  __resetCache();
  axios.get = async () => {
    throw new Error('rate limit');
  };
  const fallbackRes = await fetch(`${baseUrl}/api/app/version?currentVersion=2.2.8`);
  const fallbackBody = await fallbackRes.json();
  assert.equal(fallbackRes.status, 200);
  assert.equal(fallbackBody.success, true);
  assert.equal(fallbackBody.fallback, true);
  assert.equal(fallbackBody.updateAvailable, false);
});
