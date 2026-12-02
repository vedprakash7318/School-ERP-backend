import mongoose from 'mongoose';

const attendanceCalendarDaySchema = new mongoose.Schema(
  {
    school: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'School',
      required: true,
    },
    date: {
      type: String, // YYYY-MM-DD
      required: true,
      trim: true,
    },
    month: {
      type: String, // YYYY-MM
      required: true,
      trim: true,
    },
    dayType: {
      type: String,
      enum: ['HOLIDAY', 'WORKING_SUNDAY'],
      required: true,
    },
    title: {
      type: String,
      trim: true,
      default: '',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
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

attendanceCalendarDaySchema.index({ school: 1, date: 1 }, { unique: true });
attendanceCalendarDaySchema.index({ school: 1, month: 1 });

const AttendanceCalendarDay = mongoose.model('AttendanceCalendarDay', attendanceCalendarDaySchema);
export default AttendanceCalendarDay;
