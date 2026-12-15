const mongoose = require('mongoose');

let isConnected = false;

const connectDB = async () => {
  if (!process.env.MONGODB_URI) {
    isConnected = false;
    console.log('ℹ️ MONGODB_URI not configured; using local JSON persistence (server/data/db.json).');
    return;
  }
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
    });
    isConnected = true;
    console.log(`✅ MongoDB Connected: ${conn.connection.host}`);
  } catch (error) {
    isConnected = false;
    console.log(`⚠️ MongoDB connection unavailable (${error.message}).`);
    console.log('Using local JSON fallback (server/data/db.json).');
  }
};

module.exports = {
  connectDB,
  isDbConnected: () => isConnected,
};
