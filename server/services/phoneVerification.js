const axios = require('axios');

function getTwilioConfig() {
  const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_VERIFY_SERVICE_SID } = process.env;
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_VERIFY_SERVICE_SID) {
    const error = new Error('Phone verification is not configured on the server.');
    error.statusCode = 503;
    throw error;
  }

  return {
    accountSid: TWILIO_ACCOUNT_SID,
    authToken: TWILIO_AUTH_TOKEN,
    serviceSid: TWILIO_VERIFY_SERVICE_SID,
  };
}

async function postTwilio(path, data) {
  const config = getTwilioConfig();
  try {
    const response = await axios.post(
      `https://verify.twilio.com/v2/Services/${config.serviceSid}/${path}`,
      new URLSearchParams(data),
      {
        auth: { username: config.accountSid, password: config.authToken },
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 10000,
      }
    );
    return response.data;
  } catch (cause) {
    const error = new Error('Phone verification service is temporarily unavailable.');
    error.statusCode = cause.response?.status === 429 ? 429 : 502;
    throw error;
  }
}

exports.sendCode = async (phoneNumber) =>
  postTwilio('Verifications', { To: phoneNumber, Channel: 'sms' });

exports.verifyCode = async (phoneNumber, code) => {
  const result = await postTwilio('VerificationCheck', { To: phoneNumber, Code: code });
  return result.status === 'approved';
};
