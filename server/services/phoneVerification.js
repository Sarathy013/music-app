const crypto = require('node:crypto');
const axios = require('axios');
const JWT_SECRET = require('../config/jwtSecret');

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;
const otpStore = new Map();

function hashOtp(phoneNumber, code, salt) {
  return crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${phoneNumber}:${salt}:${code}`)
    .digest('hex');
}

function pruneExpiredOtps(now = Date.now()) {
  for (const [phone, entry] of otpStore.entries()) {
    if (entry.expiresAt <= now) {
      otpStore.delete(phone);
    }
  }
}

function createOtpForPhone(phoneNumber) {
  pruneExpiredOtps();
  const code = crypto.randomInt(100000, 1000000).toString();
  const salt = crypto.randomBytes(16).toString('hex');
  otpStore.set(phoneNumber, {
    salt,
    hash: hashOtp(phoneNumber, code, salt),
    expiresAt: Date.now() + OTP_TTL_MS,
    attempts: 0,
  });
  return code;
}

function verifyStoredOtp(phoneNumber, code) {
  pruneExpiredOtps();
  const entry = otpStore.get(phoneNumber);
  if (!entry || entry.expiresAt <= Date.now()) {
    otpStore.delete(phoneNumber);
    return false;
  }

  if (entry.attempts >= MAX_VERIFY_ATTEMPTS) {
    otpStore.delete(phoneNumber);
    const error = new Error('Too many invalid verification codes. Please request a new code.');
    error.statusCode = 429;
    throw error;
  }

  const expectedBuf = Buffer.from(entry.hash, 'hex');
  const candidateBuf = Buffer.from(hashOtp(phoneNumber, code, entry.salt), 'hex');
  const isMatch =
    expectedBuf.length === candidateBuf.length &&
    crypto.timingSafeEqual(expectedBuf, candidateBuf);

  if (!isMatch) {
    entry.attempts += 1;
    if (entry.attempts >= MAX_VERIFY_ATTEMPTS) {
      otpStore.delete(phoneNumber);
    }
    return false;
  }

  otpStore.delete(phoneNumber);
  return true;
}

function getProviderConfig() {
  const {
    TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN,
    TWILIO_VERIFY_SERVICE_SID,
    TWILIO_FROM_NUMBER,
    TWILIO_MESSAGING_SERVICE_SID,
    VONAGE_API_KEY,
    VONAGE_API_SECRET,
    VONAGE_FROM,
    TEXTBELT_API_KEY,
    SMS_WEBHOOK_URL,
    SMS_WEBHOOK_TOKEN,
    NODE_ENV,
  } = process.env;

  if (TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_VERIFY_SERVICE_SID) {
    return {
      type: 'twilio-verify',
      accountSid: TWILIO_ACCOUNT_SID,
      authToken: TWILIO_AUTH_TOKEN,
      serviceSid: TWILIO_VERIFY_SERVICE_SID,
    };
  }

  if (TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && (TWILIO_FROM_NUMBER || TWILIO_MESSAGING_SERVICE_SID)) {
    return {
      type: 'twilio-sms',
      accountSid: TWILIO_ACCOUNT_SID,
      authToken: TWILIO_AUTH_TOKEN,
      fromNumber: TWILIO_FROM_NUMBER,
      messagingServiceSid: TWILIO_MESSAGING_SERVICE_SID,
    };
  }

  if (VONAGE_API_KEY && VONAGE_API_SECRET) {
    return {
      type: 'vonage',
      apiKey: VONAGE_API_KEY,
      apiSecret: VONAGE_API_SECRET,
      from: VONAGE_FROM || 'VibeStream',
    };
  }

  if (TEXTBELT_API_KEY) {
    return {
      type: 'textbelt',
      apiKey: TEXTBELT_API_KEY,
    };
  }

  if (SMS_WEBHOOK_URL) {
    return {
      type: 'webhook',
      url: SMS_WEBHOOK_URL,
      token: SMS_WEBHOOK_TOKEN,
    };
  }

  if (NODE_ENV !== 'production') {
    return { type: 'dev-console' };
  }

  const error = new Error(
    'Phone verification is not configured on the server. Set Twilio, Vonage, Textbelt, or SMS webhook credentials.'
  );
  error.statusCode = 503;
  throw error;
}

async function postTwilioVerify(config, path, data) {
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
    const status = cause.response?.status;
    if (path === 'VerificationCheck' && status === 404) {
      return { status: 'canceled' };
    }
    if (status === 429) {
      const error = new Error('Too many SMS verification requests. Please wait and try again.');
      error.statusCode = 429;
      throw error;
    }
    if (status === 400) {
      const twilioMsg = cause.response?.data?.message;
      const error = new Error(
        twilioMsg || 'Unable to send SMS to this phone number. Check the country code and number.'
      );
      error.statusCode = 400;
      throw error;
    }
    const error = new Error('Phone verification service is temporarily unavailable.');
    error.statusCode = 502;
    throw error;
  }
}

async function sendViaTwilioSms(config, phoneNumber, message) {
  const params = {
    To: phoneNumber,
    Body: message,
  };
  if (config.messagingServiceSid) {
    params.MessagingServiceSid = config.messagingServiceSid;
  } else {
    params.From = config.fromNumber;
  }

  try {
    await axios.post(
      `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages.json`,
      new URLSearchParams(params),
      {
        auth: { username: config.accountSid, password: config.authToken },
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 10000,
      }
    );
  } catch (cause) {
    const status = cause.response?.status;
    const error = new Error(
      status === 400
        ? cause.response?.data?.message || 'Unable to send SMS to this phone number.'
        : 'Phone verification service is temporarily unavailable.'
    );
    error.statusCode = status === 429 ? 429 : status === 400 ? 400 : 502;
    throw error;
  }
}

async function sendViaVonage(config, phoneNumber, message) {
  try {
    const response = await axios.post(
      'https://rest.nexmo.com/sms/json',
      {
        api_key: config.apiKey,
        api_secret: config.apiSecret,
        to: phoneNumber.replace(/^\+/, ''),
        from: config.from,
        text: message,
      },
      { timeout: 10000 }
    );
    const firstMsg = response.data?.messages?.[0];
    if (firstMsg && firstMsg.status !== '0') {
      const error = new Error(firstMsg['error-text'] || 'Failed to deliver SMS verification code.');
      error.statusCode = 502;
      throw error;
    }
  } catch (cause) {
    if (cause.statusCode) throw cause;
    const error = new Error('Phone verification service is temporarily unavailable.');
    error.statusCode = cause.response?.status === 429 ? 429 : 502;
    throw error;
  }
}

async function sendViaTextbelt(config, phoneNumber, message) {
  try {
    const response = await axios.post(
      'https://textbelt.com/text',
      {
        phone: phoneNumber,
        message,
        key: config.apiKey,
      },
      { timeout: 10000 }
    );
    if (!response.data?.success) {
      const error = new Error(response.data?.error || 'Failed to deliver SMS verification code.');
      error.statusCode = 502;
      throw error;
    }
  } catch (cause) {
    if (cause.statusCode) throw cause;
    const error = new Error('Phone verification service is temporarily unavailable.');
    error.statusCode = cause.response?.status === 429 ? 429 : 502;
    throw error;
  }
}

async function sendViaWebhook(config, phoneNumber, code, message) {
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (config.token) {
      headers.Authorization = `Bearer ${config.token}`;
    }
    await axios.post(
      config.url,
      { phoneNumber, code, message },
      { headers, timeout: 10000 }
    );
  } catch (cause) {
    const error = new Error('Phone verification service is temporarily unavailable.');
    error.statusCode = cause.response?.status === 429 ? 429 : 502;
    throw error;
  }
}

exports.sendCode = async (phoneNumber) => {
  const config = getProviderConfig();

  if (config.type === 'twilio-verify') {
    return postTwilioVerify(config, 'Verifications', { To: phoneNumber, Channel: 'sms' });
  }

  const code = createOtpForPhone(phoneNumber);
  const message = `Your VibeStream verification code is ${code}. It expires in 10 minutes.`;

  try {
    if (config.type === 'twilio-sms') {
      await sendViaTwilioSms(config, phoneNumber, message);
    } else if (config.type === 'vonage') {
      await sendViaVonage(config, phoneNumber, message);
    } else if (config.type === 'textbelt') {
      await sendViaTextbelt(config, phoneNumber, message);
    } else if (config.type === 'webhook') {
      await sendViaWebhook(config, phoneNumber, code, message);
    } else if (config.type === 'dev-console') {
      console.info(`[VibeStream DEV OTP] Verification code for ${phoneNumber}: ${code}`);
    }
  } catch (error) {
    otpStore.delete(phoneNumber);
    throw error;
  }

  return { status: 'pending', provider: config.type };
};

exports.verifyCode = async (phoneNumber, code) => {
  const config = getProviderConfig();

  if (config.type === 'twilio-verify') {
    const result = await postTwilioVerify(config, 'VerificationCheck', { To: phoneNumber, Code: code });
    return result.status === 'approved';
  }

  return verifyStoredOtp(phoneNumber, code);
};

exports.isConfigured = () => {
  try {
    getProviderConfig();
    return true;
  } catch {
    return false;
  }
};

exports._clearOtpStoreForTests = () => {
  otpStore.clear();
};
