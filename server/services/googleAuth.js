const { OAuth2Client } = require('google-auth-library');

const googleClient = new OAuth2Client();

function authError(statusCode, message, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function getAllowedAudiences() {
  return (process.env.GOOGLE_CLIENT_IDS || process.env.GOOGLE_CLIENT_ID || '')
    .split(',')
    .map((clientId) => clientId.trim())
    .filter(Boolean);
}

async function verifyGoogleIdToken(idToken) {
  if (typeof idToken !== 'string' || idToken.length === 0 || idToken.length > 8192) {
    throw authError(400, 'A valid Google ID token is required.', 'INVALID_GOOGLE_TOKEN');
  }

  const audiences = getAllowedAudiences();
  if (audiences.length === 0) {
    throw authError(503, 'Google sign-in is not configured.', 'GOOGLE_AUTH_NOT_CONFIGURED');
  }

  let ticket;
  try {
    ticket = await googleClient.verifyIdToken({ idToken, audience: audiences });
  } catch (error) {
    if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND'].includes(error.code)) {
      throw error;
    }
    throw authError(401, 'Google ID token is invalid or expired.', 'INVALID_GOOGLE_TOKEN');
  }

  const payload = ticket.getPayload();
  const email = payload?.email?.trim().toLowerCase();
  if (
    !payload?.sub ||
    !email ||
    payload.email_verified !== true ||
    !/^\S+@\S+\.\S+$/.test(email)
  ) {
    throw authError(401, 'Google account must have a verified email address.', 'INVALID_GOOGLE_TOKEN');
  }

  const picture =
    typeof payload.picture === 'string' &&
    /^https:\/\/[a-z0-9.-]+(?:\/|$)/i.test(payload.picture)
      ? payload.picture
      : null;

  return {
    googleId: payload.sub,
    email,
    name: typeof payload.name === 'string' ? payload.name.trim().slice(0, 100) : '',
    picture,
  };
}

module.exports = { verifyGoogleIdToken };
