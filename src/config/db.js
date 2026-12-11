import mongoose from 'mongoose';

const connectDB = async () => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/school_erp';
  try {
    const conn = await mongoose.connect(uri, {
      autoIndex: process.env.SYNC_INDEXES === 'true',
      maxPoolSize: 30,
      minPoolSize: 5,
      compressors: ['zlib'],
      serverSelectionTimeoutMS: 8000,
      socketTimeoutMS: 30000,
    });
    console.log(` MongoDB Connected Successfully: ${conn.connection.host} / DB: ${conn.connection.name}`);
    return conn;
  } catch (error) {
    console.error(`❌ MongoDB Connection Error: ${error.message}`);
    process.exit(1);
  }
};

export default connectDB;
