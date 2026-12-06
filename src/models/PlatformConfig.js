import mongoose from 'mongoose';

const platformConfigSchema = new mongoose.Schema(
  {
    key: { type: String, unique: true, default: 'global' },
    appDownloadUrl: { type: String, trim: true, default: '' },
    schoolAppUrl: { type: String, trim: true, default: '' },
    allowWebRedirect: { type: Boolean, default: false },
  },
  { timestamps: true }
);

const PlatformConfig = mongoose.model('PlatformConfig', platformConfigSchema);
export default PlatformConfig;
