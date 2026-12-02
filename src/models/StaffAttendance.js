import mongoose from 'mongoose';

const staffAttendanceSchema = new mongoose.Schema(
  {
    school: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'School',
      required: true,
    },
    staff: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      required: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    date: {
      type: String, // YYYY-MM-DD (IST)
      required: true,
      trim: true,
    },
    month: {
      type: String, // YYYY-MM (IST)
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'],
      default: 'PRESENT',
    },
    checkInTime: {
      type: Date,
      default: Date.now,
    },
    latitude: {
      type: Number,
      default: null,
    },
    longitude: {
      type: Number,
      default: null,
    },
    distanceMeters: {
      type: Number,
      default: null,
    },
    deviceId: {
      type: String,
      default: null,
      trim: true,
    },
    markedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    markType: {
      type: String,
      enum: ['SELF_GEO', 'ADMIN_OVERRIDE'],
      default: 'SELF_GEO',
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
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
  }
);

staffAttendanceSchema.index({ school: 1, staff: 1, date: 1 }, { unique: true });
staffAttendanceSchema.index({ school: 1, date: 1 });
staffAttendanceSchema.index({ school: 1, staff: 1, month: 1 });
staffAttendanceSchema.index({ school: 1, date: 1, deviceId: 1 });

const StaffAttendance = mongoose.model('StaffAttendance', staffAttendanceSchema);
export default StaffAttendance;
