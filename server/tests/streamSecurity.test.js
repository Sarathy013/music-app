const test = require('node:test');
const assert = require('node:assert/strict');

const musicController = require('../controllers/musicController');
const {
  isPublicAddress,
  resolveStreamTarget,
} = require('../services/streamSecurity');

test('only approved HTTPS provider URLs are accepted', async () => {
  const dnsLookup = async () => {
    assert.fail('DNS must not be queried for a rejected URL.');
  };

  for (const url of [
    'http://aac.saavncdn.com/audio.mp4',
    'https://example.com/audio.mp4',
    'https://aac.saavncdn.com:8443/audio.mp4',
    'https://user@aac.saavncdn.com/audio.mp4',
    'https://127.0.0.1/latest/meta-data',
  ]) {
    await assert.rejects(
      resolveStreamTarget(url, dnsLookup),
      { statusCode: 400 }
    );
  }
});

test('rejects private and reserved IP addresses', () => {
  for (const address of [
    '0.0.0.0',
    '10.0.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.1',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1',
  ]) {
    assert.equal(isPublicAddress(address), false, `${address} must not be public`);
  }

  assert.equal(isPublicAddress('8.8.8.8'), true);
});

test('pins approved stream requests to resolved public addresses only', async () => {
  let lookupHost;
  const target = await resolveStreamTarget(
    'https://aac.saavncdn.com/audio.mp4',
    async (hostname, options) => {
      lookupHost = hostname;
      assert.deepEqual(options, { all: true, verbatim: true });
      return [
        { address: '8.8.8.8', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ];
    }
  );

  assert.equal(lookupHost, 'aac.saavncdn.com');
  assert.equal(target.url, 'https://aac.saavncdn.com/audio.mp4');

  const pinnedAddresses = await new Promise((resolve, reject) => {
    target.httpsAgent.options.lookup('aac.saavncdn.com', { all: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses);
    });
  });
  assert.deepEqual(pinnedAddresses, [{ address: '8.8.8.8', family: 4 }]);
  target.httpsAgent.destroy();
});

test('stream endpoint rejects untrusted destinations before opening an upstream request', async () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
  };
  let forwardedError;

  await musicController.streamAudio({
    query: { url: 'http://127.0.0.1/latest/meta-data' },
    headers: {},
  }, res, (error) => {
    forwardedError = error;
  });

  assert.equal(res.statusCode, 200);
  assert.equal(forwardedError.statusCode, 400);
  assert.match(forwardedError.message, /approved provider/i);
});
