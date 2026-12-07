const https = require('node:https');
const { lookup } = require('node:dns/promises');
const ipaddr = require('ipaddr.js');

const ALLOWED_STREAM_HOSTS = new Set([
  'aac.saavncdn.com',
  'prod-1.storage.jamendo.com',
  'prod-2.storage.jamendo.com',
  'prod-3.storage.jamendo.com',
  'www.soundhelix.com',
]);

class StreamTargetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StreamTargetError';
    this.statusCode = 400;
  }
}

function isPublicAddress(address) {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}

function createPinnedLookup(hostname, addresses) {
  return (requestedHostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    } else if (typeof options === 'number') {
      options = { family: options };
    }

    if (requestedHostname.toLowerCase() !== hostname) {
      callback(new Error('Unexpected stream host.'));
      return;
    }

    const candidates = options?.family
      ? addresses.filter((entry) => entry.family === options.family)
      : addresses;
    if (candidates.length === 0) {
      callback(new Error('No approved public address is available.'));
      return;
    }

    if (options?.all) {
      callback(null, candidates);
      return;
    }

    callback(null, candidates[0].address, candidates[0].family);
  };
}

async function resolveStreamTarget(input, dnsLookup = lookup) {
  if (typeof input !== 'string' || input.length === 0 || input.length > 2048) {
    throw new StreamTargetError('Invalid audio URL.');
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(input);
  } catch {
    throw new StreamTargetError('Invalid audio URL.');
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  if (
    parsedUrl.protocol !== 'https:' ||
    parsedUrl.username ||
    parsedUrl.password ||
    (parsedUrl.port && parsedUrl.port !== '443') ||
    !ALLOWED_STREAM_HOSTS.has(hostname)
  ) {
    throw new StreamTargetError('Audio URL is not from an approved provider.');
  }

  const resolvedAddresses = await dnsLookup(hostname, { all: true, verbatim: true });
  const publicAddresses = resolvedAddresses.filter((entry) => isPublicAddress(entry.address));
  if (publicAddresses.length === 0) {
    throw new StreamTargetError('Audio provider did not resolve to a public address.');
  }

  return {
    url: parsedUrl.toString(),
    httpsAgent: new https.Agent({
      lookup: createPinnedLookup(hostname, publicAddresses),
    }),
  };
}

module.exports = {
  ALLOWED_STREAM_HOSTS,
  StreamTargetError,
  isPublicAddress,
  resolveStreamTarget,
};
