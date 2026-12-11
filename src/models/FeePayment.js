import mongoose from 'mongoose';

const feePaymentSchema = new mongoose.Schema(
  {
    school: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'School',
      required: true,
    },
    student: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Student',
      required: true,
    },
    classRoom: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClassRoom',
      default: null,
    },
    // Immutable receipt strings captured when receipt is issued (never mutates later)
    studentName: { type: String, trim: true, default: '' },
    admissionNo: { type: String, trim: true, default: '' },
    rollNo: { type: String, trim: true, default: '' },
    parentName: { type: String, trim: true, default: '' },
    className: { type: String, trim: true, default: '' },
    sessionName: { type: String, trim: true, default: '' },
    schoolName: { type: String, trim: true, default: '' },
    schoolCode: { type: String, trim: true, default: '' },
    schoolCity: { type: String, trim: true, default: '' },
    schoolAddress: { type: String, trim: true, default: '' },
    schoolPhone: { type: String, trim: true, default: '' },
    schoolEmail: { type: String, trim: true, default: '' },
    schoolLogo: { type: String, default: '' },
    isPromotedAtPayment: { type: Boolean, default: false },
    academicSession: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AcademicSession',
      default: null,
    },
    receiptNo: { type: String, required: true, trim: true },
    amountPaid: { type: Number, required: true, min: 0 },
    paymentMode: {
      type: String,
      enum: ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER'],
      default: 'CASH',
    },
    paymentMethodId: { type: mongoose.Schema.Types.ObjectId, default: null },
    paymentMethodLabel: { type: String, trim: true, default: '' },
    collectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    collectedByName: { type: String, trim: true, default: '' },
    collectedByRole: { type: String, trim: true, default: '' },
    paymentDate: { type: Date, default: Date.now },
    transactionRef: { type: String, trim: true },
    remarks: { type: String, trim: true },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (doc, ret) => {
        if (ret._id) ret.id = ret._id.toString();
        if (ret.school) ret.schoolId = ret.school.toString();
        if (ret.student) ret.studentId = ret.student.toString();
        if (ret.classRoom) ret.classId = ret.classRoom.toString();
        if (ret.academicSession) ret.academicSessionId = ret.academicSession.toString();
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

feePaymentSchema.index({ school: 1, receiptNo: 1 }, { unique: true });
feePaymentSchema.index({ school: 1, student: 1, paymentDate: -1 });
feePaymentSchema.index({ school: 1, student: 1, classRoom: 1 });
feePaymentSchema.index({ school: 1, paymentDate: -1 });
feePaymentSchema.index({ school: 1, createdAt: -1 });
feePaymentSchema.index({ school: 1, paymentMode: 1, createdAt: -1 });
feePaymentSchema.index({ academicSession: 1 });

const FeePayment = mongoose.model('FeePayment', feePaymentSchema);
export default FeePayment;
