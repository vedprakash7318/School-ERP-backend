import mongoose from 'mongoose';

const schoolSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    code: { type: String, unique: true, sparse: true, uppercase: true, trim: true },
    admissionPrefix: { type: String, default: 'DPS', uppercase: true, trim: true },
    chargeAdmissionFeeOnPromotion: { type: Boolean, default: false },
    logo: { type: String, default: null }, // Relative upload URL e.g. /uploads/logos/xyz.png or Base64
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, required: true, trim: true },
    address: { type: String, trim: true },
    city: { type: String, trim: true },
    state: { type: String, trim: true },
    status: {
      type: String,
      enum: ['ACTIVE', 'SUSPENDED', 'BLOCKED'],
      default: 'ACTIVE',
    },
    attendanceSettings: {
      latitude: { type: Number, default: null },
      longitude: { type: Number, default: null },
      radiusMeters: { type: Number, default: 50 },
      locationName: { type: String, trim: true, default: '' },
      enforceSingleDevice: { type: Boolean, default: true },
      schoolStartTime: { type: String, trim: true, default: '09:00' },
      lateAfterTime: { type: String, trim: true, default: '09:15' },
      halfDayAfterTime: { type: String, trim: true, default: '11:30' },
      schoolEndTime: { type: String, trim: true, default: '15:00' },
    },
    paymentMethods: [
      {
        type: {
          type: String,
          enum: ['CASH', 'UPI', 'BANK_TRANSFER'],
          required: true,
        },
        label: { type: String, required: true, trim: true },
        upiId: { type: String, trim: true, default: '' },
        payeeName: { type: String, trim: true, default: '' },
        bankName: { type: String, trim: true, default: '' },
        accountHolder: { type: String, trim: true, default: '' },
        accountNumber: { type: String, trim: true, default: '' },
        ifscCode: { type: String, trim: true, default: '' },
        instructions: { type: String, trim: true, default: '' },
        isActive: { type: Boolean, default: true },
      },
    ],
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (doc, ret) => {
        if (ret._id) ret.id = ret._id.toString();
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (doc, ret) => {
        if (ret._id) ret.id = ret._id.toString();
        return ret;
      },
    },
  }
);

schoolSchema.index({ status: 1 });
schoolSchema.index({ createdAt: -1 });

const School = mongoose.model('School', schoolSchema);
export default School;
