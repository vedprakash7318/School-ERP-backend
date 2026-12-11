import mongoose from 'mongoose';
import {
  FeeStructure,
  FeePayment,
  Student,
  School,
  AcademicSession,
} from '../models/index.js';
import { getSchoolId } from '../utils/schoolHelper.js';
import {
  computeStudentFeeLedger,
  filterPaymentsForCurrentClass,
  formatClassLabel,
  resolvePaymentClassMeta,
  buildPreviousClassFeeSummary,
} from '../utils/feeLedger.js';

// Helper to convert number to words for printable fee receipts
export function numberToWords(num) {
  if (num === 0) return 'Zero Rupees Only';
  if (!num || isNaN(num)) return '';

  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  function inWords(n) {
    if (n < 20) return a[n];
    const digit = n % 10;
    if (n < 100) return b[Math.floor(n / 10)] + (digit ? ' ' + a[digit] : '');
    if (n < 1000) return inWords(Math.floor(n / 100)) + ' Hundred' + (n % 100 !== 0 ? ' ' + inWords(n % 100) : '');
    if (n < 100000) return inWords(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 !== 0 ? ' ' + inWords(n % 1000) : '');
    if (n < 10000000) return inWords(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 !== 0 ? ' ' + inWords(n % 100000) : '');
    return inWords(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 !== 0 ? ' ' + inWords(n % 10000000) : '');
  }

  const rounded = Math.round(num);
  return inWords(rounded) + ' Rupees Only';
}

// 1. Get Fee Structures
export const getFeeStructures = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);

    const [activeSession, structures] = await Promise.all([
      AcademicSession.findOne({ school: schoolId, isActive: true }).lean(),
      FeeStructure.find({ school: schoolId })
        .populate('academicSession', 'name isActive')
        .sort({ className: 1 })
        .lean(),
    ]);

    res.status(200).json({
      success: true,
      data: structures.map((s) => ({ ...s, id: s._id.toString() })),
      activeSession,
    });
  } catch (error) {
    next(error);
  }
};

// 2. Create or Update Fee Structure (prevent duplicate fee structure for the same class)
export const saveFeeStructure = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { className, academicSessionId, billingCycle, heads } = req.body;

    if (!className || !academicSessionId || !heads || heads.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Class Name, Academic Session, and at least one Fee Head are required.',
      });
    }

    const cleanClassName = className.trim();
    const escapedClassName = cleanClassName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const duplicateFilter = {
      school: schoolId,
      academicSession: academicSessionId,
      className: { $regex: new RegExp(`^${escapedClassName}$`, 'i') },
    };
    if (req.params.id) {
      duplicateFilter._id = { $ne: req.params.id };
    }

    const existingStructure = await FeeStructure.findOne(duplicateFilter).lean();
    if (existingStructure) {
      return res.status(400).json({
        success: false,
        message: `Fee structure for "${cleanClassName}" already exists in this academic session. Please edit the existing structure instead.`,
      });
    }

    let totalAnnualFee = 0;
    const formattedHeads = heads.map((h) => {
      const amt = parseFloat(h.amount) || 0;
      const freq = parseInt(h.frequency) || 1;
      totalAnnualFee += amt * freq;
      return {
        name: h.name.trim(),
        amount: amt,
        frequency: freq,
        isAdmissionFee: Boolean(h.isAdmissionFee) || /admission/i.test(h.name || ''),
      };
    });

    let structure;
    if (req.params.id) {
      structure = await FeeStructure.findOneAndUpdate(
        { _id: req.params.id, school: schoolId },
        {
          school: schoolId,
          academicSession: academicSessionId,
          className: cleanClassName,
          billingCycle: billingCycle || 'MONTHLY',
          totalAnnualFee,
          heads: formattedHeads,
        },
        { new: true }
      ).populate('academicSession', 'name isActive');

      if (!structure) {
        return res.status(404).json({ success: false, message: 'Fee structure not found' });
      }
    } else {
      const created = await FeeStructure.create({
        school: schoolId,
        academicSession: academicSessionId,
        className: cleanClassName,
        billingCycle: billingCycle || 'MONTHLY',
        totalAnnualFee,
        heads: formattedHeads,
      });
      structure = await FeeStructure.findById(created._id).populate('academicSession', 'name isActive');
    }

    res.status(200).json({
      success: true,
      message: 'Fee structure saved successfully!',
      data: structure,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({
        success: false,
        message: 'A fee structure for this class already exists in the selected academic session.',
      });
    }
    next(error);
  }
};

// 3. Delete Fee Structure
export const deleteFeeStructure = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;

    await FeeStructure.findOneAndDelete({ _id: id, school: schoolId });
    res.status(200).json({ success: true, message: 'Fee structure deleted successfully' });
  } catch (error) {
    next(error);
  }
};

// 4. Collect Fee & Generate Printable Receipt
export const collectFee = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const {
      studentId,
      amountPaid,
      paymentMode,
      paymentMethodId,
      paymentMethodLabel,
      collectedByName,
      transactionRef,
      remarks,
      academicSessionId,
    } = req.body;

    if (!studentId || !amountPaid || parseFloat(amountPaid) <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Valid Student and Amount Paid are required.',
      });
    }

    const [student, school] = await Promise.all([
      Student.findOne({ _id: studentId, school: schoolId }).populate('classRoom'),
      School.findById(schoolId),
    ]);

    if (!student) {
      return res.status(404).json({ success: false, message: 'Student record not found.' });
    }

    let resolvedMethodLabel = paymentMethodLabel ? String(paymentMethodLabel).trim() : '';
    if (paymentMethodId && mongoose.Types.ObjectId.isValid(paymentMethodId)) {
      const matchedMethod = (school.paymentMethods || []).find(
        (m) => m._id.toString() === String(paymentMethodId)
      );
      if (matchedMethod && !resolvedMethodLabel) {
        resolvedMethodLabel = matchedMethod.label;
      }
    }

    const resolvedCollectorName =
      (collectedByName && String(collectedByName).trim()) ||
      req.user?.name ||
      'Admin';

    // Generate unique Receipt No: [PREFIX]-REC-[YEAR]-[0001]
    const year = new Date().getFullYear();
    const count = await FeePayment.countDocuments({ school: schoolId });
    const receiptNo = `${school.admissionPrefix || 'DPS'}-REC-${year}-${String(count + 1).padStart(4, '0')}`;

    const snapshotClassLabel = formatClassLabel(student.classRoom);

    const payment = await FeePayment.create({
      school: schoolId,
      student: studentId,
      classRoom: student.classRoom?._id || student.classRoom || null,
      className: snapshotClassLabel,
      rollNo: student.rollNo || '',
      isPromotedAtPayment: Boolean(student.isPromoted),
      academicSession: academicSessionId || student.academicSession,
      receiptNo,
      amountPaid: parseFloat(amountPaid),
      paymentMode: paymentMode || 'CASH',
      paymentMethodId:
        paymentMethodId && mongoose.Types.ObjectId.isValid(paymentMethodId)
          ? paymentMethodId
          : null,
      paymentMethodLabel: resolvedMethodLabel,
      collectedBy: req.user?._id || null,
      collectedByName: resolvedCollectorName,
      collectedByRole: req.user?.role || '',
      paymentDate: new Date(),
      transactionRef: transactionRef || '',
      remarks: remarks || '',
    });

    const populatedPayment = await FeePayment.findById(payment._id)
      .populate({
        path: 'student',
        populate: { path: 'classRoom', select: 'name section' },
      })
      .populate('classRoom', 'name section')
      .populate('academicSession', 'name');

    const paymentData = populatedPayment.toObject();
    const classMeta = resolvePaymentClassMeta(paymentData, paymentData.student);
    paymentData.paymentClassName = classMeta.paymentClassName;
    paymentData.currentClassName = classMeta.currentClassName;
    paymentData.wasPromotedAfterPayment = classMeta.wasPromotedAfterPayment;
    paymentData.amountInWords = numberToWords(paymentData.amountPaid);
    paymentData.school = {
      name: school.name,
      logo: school.logo,
      address: school.address,
      phone: school.phone,
      email: school.email,
    };

    res.status(201).json({
      success: true,
      message: 'Fee collected successfully!',
      data: paymentData,
    });
  } catch (error) {
    next(error);
  }
};

// 5. Get Fee Receipts with server-side pagination, search & filters
export const getFeeReceipts = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const search = req.query.search ? req.query.search.trim() : '';
    const paymentMode = req.query.paymentMode || '';

    const skip = (page - 1) * limit;

    const query = { school: schoolId };
    if (paymentMode) query.paymentMode = paymentMode;

    if (search) {
      const regex = new RegExp(search, 'i');
      const matchingStudents = await Student.find({
        school: schoolId,
        $or: [
          { firstName: regex },
          { lastName: regex },
          { admissionNo: regex },
        ],
      })
        .select('_id')
        .lean();

      const studentIds = matchingStudents.map((s) => s._id);

      query.$or = [
        { receiptNo: regex },
        { transactionRef: regex },
        { student: { $in: studentIds } },
      ];
    }

    const [total, payments] = await Promise.all([
      FeePayment.countDocuments(query),
      FeePayment.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate({
          path: 'student',
          select: 'firstName lastName admissionNo rollNo isPromoted promotedFromClass promotedAt promotionHistory',
          populate: { path: 'classRoom', select: 'name section' },
        })
        .populate('classRoom', 'name section')
        .populate('academicSession', 'name')
        .lean(),
    ]);

    const dataWithWords = payments.map((p) => {
      const classMeta = resolvePaymentClassMeta(p, p.student);
      return {
        ...p,
        id: p._id.toString(),
        paymentClassName: classMeta.paymentClassName,
        currentClassName: classMeta.currentClassName,
        wasPromotedAfterPayment: classMeta.wasPromotedAfterPayment,
        amountInWords: numberToWords(p.amountPaid),
      };
    });

    res.status(200).json({
      success: true,
      data: dataWithWords,
      pagination: {
        page,
        limit,
        totalRecords: total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    next(error);
  }
};

// 6. Get Single Receipt Details for Printing
export const getReceiptDetails = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id, receiptNo } = req.params;
    const lookup = id || receiptNo;

    const query = mongoose.Types.ObjectId.isValid(lookup)
      ? { school: schoolId, _id: lookup }
      : { school: schoolId, receiptNo: lookup };

    const [payment, school] = await Promise.all([
      FeePayment.findOne(query)
        .populate({
          path: 'student',
          populate: { path: 'classRoom', select: 'name section' },
        })
        .populate('classRoom', 'name section')
        .populate('academicSession', 'name'),
      School.findById(schoolId).select('name logo address phone email code city chargeAdmissionFeeOnPromotion'),
    ]);

    if (!payment) {
      return res.status(404).json({ success: false, message: 'Fee receipt not found' });
    }

    const receipt = payment.toObject();
    const classMeta = resolvePaymentClassMeta(receipt, receipt.student);
    receipt.paymentClassName = classMeta.paymentClassName;
    receipt.currentClassName = classMeta.currentClassName;
    receipt.wasPromotedAfterPayment = classMeta.wasPromotedAfterPayment;

    // Attach previous-class clearance summary when viewing an old or promoted student's receipt
    if (receipt.student?.isPromoted) {
      const studentObj = receipt.student;
      const latestHistory =
        Array.isArray(studentObj.promotionHistory) && studentObj.promotionHistory.length > 0
          ? studentObj.promotionHistory[studentObj.promotionHistory.length - 1]
          : null;

      if (latestHistory?.previousFeeSummary) {
        receipt.previousClassFeeSummary = {
          className: latestHistory.fromClassName || studentObj.promotedFromClass,
          ...latestHistory.previousFeeSummary,
        };
      } else if (studentObj.promotedFromClass) {
        const prevClassBaseName = studentObj.promotedFromClass.split(' - ')[0].trim();
        const [allStudentPayments, prevStructure] = await Promise.all([
          FeePayment.find({ school: schoolId, student: studentObj._id }).lean(),
          FeeStructure.findOne({
            school: schoolId,
            className: prevClassBaseName,
          }).lean(),
        ]);
        receipt.previousClassFeeSummary = buildPreviousClassFeeSummary({
          student: studentObj,
          fromClassName: studentObj.promotedFromClass,
          beforeDate: studentObj.promotedAt,
          payments: allStudentPayments,
          feeStructure: prevStructure,
          school,
        });
      }
    }

    receipt.amountInWords = numberToWords(receipt.amountPaid);
    receipt.school = school;

    res.status(200).json({ success: true, data: receipt });
  } catch (error) {
    next(error);
  }
};

// 7. Get Student Fee Ledger
export const getStudentFeeLedger = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { studentId } = req.params;

    const [student, payments, school] = await Promise.all([
      Student.findOne({ _id: studentId, school: schoolId })
        .populate('classRoom')
        .populate('academicSession'),
      FeePayment.find({ school: schoolId, student: studentId }).sort({ paymentDate: -1 }),
      School.findById(schoolId).select('name logo phone email address admissionPrefix chargeAdmissionFeeOnPromotion'),
    ]);

    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    // Determine applicable fee structure
    let feeStructure = null;
    let targetSessionId = student.academicSession?._id || student.academicSession;
    if (!targetSessionId) {
      const activeSess = await AcademicSession.findOne({ school: schoolId, isActive: true });
      if (activeSess) targetSessionId = activeSess._id;
    }
    if (student.classRoom && targetSessionId) {
      feeStructure = await FeeStructure.findOne({
        school: schoolId,
        academicSession: targetSessionId,
        className: student.classRoom.name,
      });
    }

    const ledgerPayments = filterPaymentsForCurrentClass({ student, payments, targetSessionId });

    const ledger = computeStudentFeeLedger({ student, feeStructure, payments: ledgerPayments, school });

    const enrichedPayments = payments.map((p) => {
      const obj = p.toObject();
      const classMeta = resolvePaymentClassMeta(obj, student);
      obj.paymentClassName = classMeta.paymentClassName;
      obj.currentClassName = classMeta.currentClassName;
      obj.wasPromotedAfterPayment = classMeta.wasPromotedAfterPayment;
      obj.amountInWords = numberToWords(obj.amountPaid);
      return obj;
    });

    let promotionHistory = Array.isArray(student.promotionHistory)
      ? student.promotionHistory.map((h) => (typeof h.toObject === 'function' ? h.toObject() : h))
      : [];

    if (student.isPromoted && promotionHistory.length === 0 && student.promotedFromClass) {
      const prevClassBase = student.promotedFromClass.split(' - ')[0].trim();
      const prevFeeStructure = prevClassBase
        ? await FeeStructure.findOne({
            school: schoolId,
            ...(targetSessionId ? { academicSession: targetSessionId } : {}),
            className: prevClassBase,
          })
        : null;
      const prevSummary = buildPreviousClassFeeSummary({
        student,
        fromClassName: student.promotedFromClass,
        beforeDate: student.promotedAt,
        payments,
        feeStructure: prevFeeStructure,
        school,
      });
      promotionHistory = [
        {
          fromClassName: student.promotedFromClass,
          toClassName: formatClassLabel(student.classRoom),
          toRollNo: student.rollNo || '',
          promotedAt: student.promotedAt,
          previousFeeSummary: prevSummary,
        },
      ];
    }

    res.status(200).json({
      success: true,
      data: {
        student,
        school,
        feeStructure,
        ...ledger,
        promotionHistory,
        payments: enrichedPayments,
        summary: {
          totalAnnualFee: ledger.totalAnnualFee,
          dueTillDate: ledger.dueTillDate,
          totalPaid: ledger.totalPaid,
          pendingDue: ledger.pendingDue,
          balanceDue: ledger.balanceDue,
          sessionBalanceDue: ledger.sessionBalanceDue,
          isFullyPaid: ledger.isFullyPaid,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// Get single Fee Structure by ID
export const getFeeStructureById = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;

    const structure = await FeeStructure.findOne({ _id: id, school: schoolId })
      .populate('academicSession', 'name isActive');

    if (!structure) {
      return res.status(404).json({ success: false, message: 'Fee structure not found' });
    }

    res.status(200).json({
      success: true,
      data: structure,
    });
  } catch (error) {
    next(error);
  }
};

// 8. Payment Methods Management (UPI, Bank Transfer, Cheque, Other)
export const getPaymentMethods = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const school = await School.findById(schoolId).select('name paymentMethods');
    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found' });
    }
    res.status(200).json({
      success: true,
      data: school.paymentMethods || [],
      schoolName: school.name,
    });
  } catch (error) {
    next(error);
  }
};

export const createPaymentMethod = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const {
      type,
      label,
      upiId,
      payeeName,
      bankName,
      accountHolder,
      accountNumber,
      ifscCode,
      instructions,
    } = req.body;

    if (!type || !label?.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Payment method type and label are required.',
      });
    }

    if (type === 'UPI' && !upiId?.trim()) {
      return res.status(400).json({
        success: false,
        message: 'UPI ID is required for UPI payment method.',
      });
    }

    if (type === 'BANK_TRANSFER' && (!bankName?.trim() || !accountNumber?.trim() || !ifscCode?.trim())) {
      return res.status(400).json({
        success: false,
        message: 'Bank Name, Account Number, and IFSC Code are required.',
      });
    }

    const school = await School.findById(schoolId);
    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found' });
    }

    school.paymentMethods.push({
      type,
      label: label.trim(),
      upiId: upiId?.trim() || '',
      payeeName: payeeName?.trim() || school.name || '',
      bankName: bankName?.trim() || '',
      accountHolder: accountHolder?.trim() || school.name || '',
      accountNumber: accountNumber?.trim() || '',
      ifscCode: ifscCode?.trim().toUpperCase() || '',
      instructions: instructions?.trim() || '',
      isActive: true,
    });

    await school.save();
    res.status(201).json({
      success: true,
      message: 'Payment method added successfully!',
      data: school.paymentMethods,
    });
  } catch (error) {
    next(error);
  }
};

export const updatePaymentMethod = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { methodId } = req.params;
    const school = await School.findById(schoolId);
    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found' });
    }

    const method = school.paymentMethods.id(methodId);
    if (!method) {
      return res.status(404).json({ success: false, message: 'Payment method not found' });
    }

    const fields = [
      'type',
      'label',
      'upiId',
      'payeeName',
      'bankName',
      'accountHolder',
      'accountNumber',
      'ifscCode',
      'instructions',
      'isActive',
    ];
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        method[f] = typeof req.body[f] === 'string' ? req.body[f].trim() : req.body[f];
      }
    }

    await school.save();
    res.status(200).json({
      success: true,
      message: 'Payment method updated!',
      data: school.paymentMethods,
    });
  } catch (error) {
    next(error);
  }
};

export const deletePaymentMethod = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { methodId } = req.params;
    const school = await School.findById(schoolId);
    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found' });
    }

    school.paymentMethods = school.paymentMethods.filter(
      (m) => m._id.toString() !== methodId
    );
    await school.save();
    res.status(200).json({
      success: true,
      message: 'Payment method removed!',
      data: school.paymentMethods,
    });
  } catch (error) {
    next(error);
  }
};
