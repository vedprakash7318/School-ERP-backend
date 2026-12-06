import mongoose from 'mongoose';

const enquirySchema = new mongoose.Schema(
  {
    schoolName: { type: String, required: true, trim: true },
    contactName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, lowercase: true, trim: true, default: '' },
    city: { type: String, trim: true, default: '' },
    studentCount: { type: String, trim: true, default: '' },
    message: { type: String, trim: true, default: '' },
    source: {
      type: String,
      enum: ['WEBSITE', 'TRIAL_SIGNUP', 'WHATSAPP', 'CALL'],
      default: 'WEBSITE',
    },
    status: {
      type: String,
      enum: ['NEW', 'CONTACTED', 'TRIAL_STARTED', 'CONVERTED', 'CLOSED'],
      default: 'NEW',
    },
    school: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'School',
      default: null,
    },
    notes: { type: String, trim: true, default: '' },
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

enquirySchema.index({ status: 1, createdAt: -1 });
enquirySchema.index({ phone: 1 });

const Enquiry = mongoose.model('Enquiry', enquirySchema);
export default Enquiry;
