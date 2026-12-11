import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true },
    phone: { type: String, trim: true },
    role: {
      type: String,
      enum: ['SUPER_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'STAFF', 'TEACHER'],
      default: 'SCHOOL_ADMIN',
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'SUSPENDED', 'BLOCKED', 'INACTIVE'],
      default: 'ACTIVE',
    },
    school: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'School',
      default: null,
    },
    permissions: {
      students: { type: String, enum: ['NONE', 'READ', 'WRITE'], default: 'WRITE' },
      fees: { type: String, enum: ['NONE', 'READ', 'WRITE'], default: 'WRITE' },
      staff: { type: String, enum: ['NONE', 'READ', 'WRITE'], default: 'WRITE' },
      classes: { type: String, enum: ['NONE', 'READ', 'WRITE'], default: 'WRITE' },
      subjects: { type: String, enum: ['NONE', 'READ', 'WRITE'], default: 'WRITE' },
      attendance: { type: String, enum: ['NONE', 'READ', 'WRITE'], default: 'WRITE' },
      sessions: { type: String, enum: ['NONE', 'READ', 'WRITE'], default: 'READ' },
      settings: { type: String, enum: ['NONE', 'READ', 'WRITE'], default: 'READ' },
    },
    registeredDeviceId: { type: String, default: null, trim: true },
    registeredDeviceLabel: { type: String, default: null, trim: true },
    deviceBoundAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (doc, ret) => {
        if (ret._id) ret.id = ret._id.toString();
        if (ret.school) {
          ret.schoolId = ret.school._id ? ret.school._id.toString() : ret.school.toString();
        }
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

userSchema.virtual('schoolId').get(function () {
  if (!this.school) return null;
  return this.school._id ? this.school._id.toString() : this.school.toString();
});

userSchema.index({ school: 1, role: 1 });
userSchema.index({ school: 1, role: 1, status: 1 });
userSchema.index({ school: 1, status: 1 });

const User = mongoose.model('User', userSchema);
export default User;
