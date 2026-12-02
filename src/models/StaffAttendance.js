import mongoose from 'mongoose';

const editHistorySchema = new mongoose.Schema(
  {
    previousStatus: { type: String, default: null },
    newStatus: { type: String, required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    updatedByName: { type: String, trim: true, default: '' },
    updatedByRole: { type: String, trim: true, default: '' },
    reason: { type: String, trim: true, default: '' },
    updatedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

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
      default: null,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    personName: { type: String, trim: true, default: '' },
    personRole: { type: String, trim: true, default: 'STAFF' },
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
      default: null,
    },
    checkOutTime: {
      type: Date,
      default: null,
    },
    workingMinutes: {
      type: Number,
      default: 0,
    },
    isLate: {
      type: Boolean,
      default: false,
    },
    lateMinutes: {
      type: Number,
      default: 0,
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
    checkOutLatitude: {
      type: Number,
      default: null,
    },
    checkOutLongitude: {
      type: Number,
      default: null,
    },
    checkOutDistanceMeters: {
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
      enum: ['SELF_GEO', 'SELF_LEAVE', 'ADMIN_OVERRIDE'],
      default: 'SELF_GEO',
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
    editHistory: {
      type: [editHistorySchema],
      default: [],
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

staffAttendanceSchema.index(
  { school: 1, staff: 1, date: 1 },
  { unique: true, partialFilterExpression: { staff: { $type: 'objectId' } } }
);
staffAttendanceSchema.index(
  { school: 1, user: 1, date: 1 },
  { unique: true, partialFilterExpression: { user: { $type: 'objectId' } } }
);
staffAttendanceSchema.index({ school: 1, date: 1 });
staffAttendanceSchema.index({ school: 1, staff: 1, month: 1 });
staffAttendanceSchema.index({ school: 1, user: 1, month: 1 });
staffAttendanceSchema.index({ school: 1, date: 1, deviceId: 1 });

const StaffAttendance = mongoose.model('StaffAttendance', staffAttendanceSchema);
export default StaffAttendance;
