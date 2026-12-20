const mongoose = require('mongoose');
const config = require('./config');

/**
 * Connect to MongoDB.
 *
 * With MONGODB_URI set (for example a free MongoDB Atlas cluster) orders are
 * persisted. Without it we start an in-memory MongoDB, which is what the free
 * Render deployment uses: the app is fully functional, but the data resets
 * whenever the instance restarts.
 */
async function connect() {
  let uri = config.mongoUri;
  if (!uri) {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    const mem = await MongoMemoryServer.create();
    uri = mem.getUri();
    console.log('[db] no MONGODB_URI set - using in-memory MongoDB (data resets on restart)');
  } else {
    console.log('[db] connecting to MongoDB');
  }

  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  console.log('[db] connected');
  return mongoose.connection;
}

module.exports = { connect };
