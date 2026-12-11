import mongoose from 'mongoose';
import {
  Student,
  ClassRoom,
  AcademicSession,
  FeePayment,
  FeeStructure,
  School,
  SubjectAssignment,
} from '../models/index.js';
import { numberToWords } from './feeController.js';
import { getSchoolId } from '../utils/schoolHelper.js';
import {
  computeStudentFeeLedger,
  filterPaymentsForCurrentClass,
  formatClassLabel,
  resolvePaymentClassMeta,
  buildPreviousClassFeeSummary,
} from '../utils/feeLedger.js';

// Get Students list with server-side pagination, search, class filter, session filter, and status filter
export const getStudents = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const search = req.query.search ? req.query.search.trim() : '';
    const classId = req.query.classId || '';
    const sessionId = req.query.sessionId || '';
    const status = req.query.status || '';

    const skip = (page - 1) * limit;

    const query = { school: schoolId };
    if (classId && classId !== 'undefined' && mongoose.Types.ObjectId.isValid(classId)) {
      query.classRoom = classId;
    }
    if (sessionId && sessionId !== 'undefined' && mongoose.Types.ObjectId.isValid(sessionId)) {
      query.academicSession = sessionId;
    }
    if (status) {
      query.status = status;
    } else {
      query.status = { $ne: 'DELETED' };
    }

    if (search) {
      const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escapedSearch, 'i');
      query.$or = [
        { firstName: regex },
        { lastName: regex },
        { admissionNo: regex },
        { rollNo: regex },
        { parentName: regex },
        { motherName: regex },
        { parentPhone: regex },
        { secondaryPhone: regex },
        {
          $expr: {
            $regexMatch: {
              input: { $concat: [{ $ifNull: ['$firstName', ''] }, ' ', { $ifNull: ['$lastName', ''] }] },
              regex: escapedSearch,
              options: 'i',
            },
          },
        },
      ];
    }

    const isCompact = req.query.compact === '1';

    let studentsQuery = Student.find(query)
      .sort({ classRoom: 1, rollNo: 1 })
      .skip(skip)
      .limit(limit);

    if (isCompact) {
      studentsQuery = studentsQuery.select(
        'firstName lastName parentName rollNo admissionNo classRoom academicSession status isPromoted promotedFromClass'
      );
    } else {
      studentsQuery = studentsQuery.select(
        'firstName lastName parentName parentPhone rollNo admissionNo classRoom academicSession status isPromoted promotedFromClass createdAt'
      );
    }

    const [total, rawStudents] = await Promise.all([
      Student.countDocuments(query),
      studentsQuery
        .populate('classRoom', 'name section')
        .populate('academicSession', 'name')
        .lean(),
    ]);

    const students = rawStudents.map((s) => ({
      ...s,
      id: s._id.toString(),
      schoolId: s.school ? s.school.toString() : null,
      classId: s.classRoom?._id ? s.classRoom._id.toString() : s.classRoom?.toString(),
      academicSessionId: s.academicSession?._id
        ? s.academicSession._id.toString()
        : s.academicSession?.toString(),
    }));

    res.status(200).json({
      success: true,
      data: students,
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

// Get Admission Metadata (Classes with Teachers, Next Roll No, Next Admission No, Class Fee Structure)
export const getAdmissionMeta = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { classId } = req.query;

    const [school, activeSession, classes, allStudentsInSchool] = await Promise.all([
      School.findById(schoolId).select('name code admissionPrefix').lean(),
      AcademicSession.findOne({ school: schoolId, isActive: true }).lean(),
      ClassRoom.find({ school: schoolId })
        .sort({ name: 1, section: 1 })
        .populate('classTeacher', 'name email phone designation')
        .lean(),
      Student.find({
        school: schoolId,
        status: { $ne: 'DELETED' },
      })
        .select('admissionNo')
        .lean(),
    ]);

    // Next sequential admission number (Format: ADM-YYYY-001, count-based)
    const year = new Date().getFullYear();
    const prefix = school?.admissionPrefix || 'ADM';

    let maxAdmSeq = 0;
    for (const s of allStudentsInSchool) {
      if (s.admissionNo) {
        const match = s.admissionNo.match(/(\d+)$/);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > maxAdmSeq) maxAdmSeq = num;
        }
      }
    }
    const nextAdmCount = Math.max(allStudentsInSchool.length, maxAdmSeq) + 1;
    const nextAdmissionNo = `${prefix}-${year}-${String(nextAdmCount).padStart(3, '0')}`;

    let nextRollNo = '1';
    let classStudentCount = 0;
    let selectedClassInfo = null;
    let classFeeStructure = null;

    if (classId) {
      selectedClassInfo = classes.find((c) => c._id.toString() === classId.toString());

      const [studentsInClass, matchedFeeStruct] = await Promise.all([
        Student.find({
          school: schoolId,
          classRoom: classId,
          status: { $ne: 'DELETED' },
        })
          .select('rollNo')
          .lean(),
        selectedClassInfo
          ? FeeStructure.findOne({
              school: schoolId,
              className: selectedClassInfo.name,
            }).lean()
          : Promise.resolve(null),
      ]);

      classStudentCount = studentsInClass.length;
      classFeeStructure = matchedFeeStruct;

      // Find max numeric rollNo to prevent any collision
      let maxRoll = 0;
      for (const s of studentsInClass) {
        const num = parseInt(s.rollNo, 10);
        if (!isNaN(num) && num > maxRoll) maxRoll = num;
      }
      nextRollNo = String(Math.max(classStudentCount, maxRoll) + 1);
    }

    res.status(200).json({
      success: true,
      data: {
        classes: classes.map((c) => ({
          id: c._id.toString(),
          name: c.name,
          section: c.section,
          roomNumber: c.roomNumber,
          capacity: c.capacity,
          classTeacher: c.classTeacher
            ? {
                id: c.classTeacher._id.toString(),
                name: c.classTeacher.name,
                email: c.classTeacher.email,
                phone: c.classTeacher.phone,
                designation: c.classTeacher.designation,
              }
            : null,
        })),
        activeSession,
        nextAdmissionNo,
        nextRollNo,
        classStudentCount,
        totalStudentsInSchool: allStudentsInSchool.length,
        selectedClassInfo: selectedClassInfo
          ? {
              id: selectedClassInfo._id.toString(),
              name: selectedClassInfo.name,
              section: selectedClassInfo.section,
              roomNumber: selectedClassInfo.roomNumber,
              capacity: selectedClassInfo.capacity,
              classTeacher: selectedClassInfo.classTeacher
                ? {
                    id: selectedClassInfo.classTeacher._id.toString(),
                    name: selectedClassInfo.classTeacher.name,
                    email: selectedClassInfo.classTeacher.email,
                    phone: selectedClassInfo.classTeacher.phone,
                    designation: selectedClassInfo.classTeacher.designation,
                  }
                : null,
            }
          : null,
        classFeeStructure: classFeeStructure
          ? {
              id: classFeeStructure._id.toString(),
              className: classFeeStructure.className,
              billingCycle: classFeeStructure.billingCycle,
              totalAnnualFee: classFeeStructure.totalAnnualFee,
              heads: classFeeStructure.heads,
            }
          : null,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Create Student (Admin Direct Admission)
export const createStudent = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const {
      classId,
      academicSessionId,
      admissionNo,
      rollNo,
      firstName,
      lastName,
      gender,
      dob,
      bloodGroup,
      aadharNo,
      category,
      nationality,
      photo,
      parentName,
      fatherOccupation,
      motherName,
      motherOccupation,
      parentPhone,
      secondaryPhone,
      email,
      address,
      previousSchool,
      previousBoard,
      previousMarks,
      hasTC,
      healthNotes,
      documentsChecked,
      declarationAccepted,
      status,
    } = req.body;

    // 1. Resolve Student Name
    let finalFirstName = firstName ? firstName.trim() : '';
    let finalLastName = lastName ? lastName.trim() : '';
    const fullNameInput = req.body.name || req.body.fullName;
    if ((!finalFirstName || !finalLastName) && fullNameInput) {
      const parts = fullNameInput.trim().split(' ');
      finalFirstName = parts[0] || 'Student';
      finalLastName = parts.slice(1).join(' ') || '.';
    }

    // 2. Resolve Parent Details
    const finalParentName = (parentName || req.body.fatherName || '').trim();
    const finalParentPhone = (parentPhone || req.body.fatherMobile || '').trim();

    // 3. Resolve Academic Session
    let targetSessionId = academicSessionId;
    if (!targetSessionId) {
      const activeSess = await AcademicSession.findOne({ school: schoolId, isActive: true });
      if (activeSess) targetSessionId = activeSess._id;
    }

    // 4. Resolve Admission / Registration No (Auto-generate if missing)
    let finalAdmissionNo = (admissionNo || req.body.regis || '').trim();
    if (!finalAdmissionNo) {
      const school = await School.findById(schoolId);
      const prefix = school?.admissionPrefix || 'ADM';
      const year = new Date().getFullYear();
      const allStudentsInSchool = await Student.find({
        school: schoolId,
        status: { $ne: 'DELETED' },
      }).select('admissionNo');

      let maxAdmSeq = 0;
      for (const s of allStudentsInSchool) {
        if (s.admissionNo) {
          const match = s.admissionNo.match(/(\d+)$/);
          if (match) {
            const num = parseInt(match[1], 10);
            if (!isNaN(num) && num > maxAdmSeq) maxAdmSeq = num;
          }
        }
      }
      const nextAdmCount = Math.max(allStudentsInSchool.length, maxAdmSeq) + 1;
      finalAdmissionNo = `${prefix}-${year}-${String(nextAdmCount).padStart(3, '0')}`;
    }

    // 5. Resolve Roll No (Auto-calculate next in class if missing based on actual enrolled count)
    let finalRollNo = (rollNo ? String(rollNo) : '').trim();
    if (!finalRollNo && classId) {
      const studentsInClass = await Student.find({
        school: schoolId,
        classRoom: classId,
        status: { $ne: 'DELETED' },
      }).select('rollNo');

      let maxRoll = 0;
      for (const s of studentsInClass) {
        const num = parseInt(s.rollNo, 10);
        if (!isNaN(num) && num > maxRoll) maxRoll = num;
      }
      finalRollNo = String(Math.max(studentsInClass.length, maxRoll) + 1);
    }

    if (!classId || !finalAdmissionNo || !finalRollNo || !finalFirstName || !finalParentName || !finalParentPhone) {
      return res.status(400).json({
        success: false,
        message: 'Class, Student Name, Father Name, and Father Mobile are required.',
      });
    }

    // Check admissionNo uniqueness
    const existingAdm = await Student.findOne({
      school: schoolId,
      admissionNo: finalAdmissionNo,
    });
    if (existingAdm) {
      return res.status(400).json({
        success: false,
        message: `Student with Admission No "${finalAdmissionNo}" already exists in this school.`,
      });
    }

    // Check rollNo uniqueness in this class
    const existingRoll = await Student.findOne({
      school: schoolId,
      classRoom: classId,
      rollNo: finalRollNo,
    });
    if (existingRoll) {
      return res.status(400).json({
        success: false,
        message: `Roll No "${finalRollNo}" is already allocated to another student in this class.`,
      });
    }

    // 6. Optionally create / save Fee Structure if submitted with admission
    if (req.body.feeStructure && targetSessionId) {
      const fsInput = req.body.feeStructure;
      const targetClass = await ClassRoom.findById(classId);
      if (targetClass && fsInput.heads && fsInput.heads.length > 0) {
        const existingFs = await FeeStructure.findOne({
          school: schoolId,
          className: targetClass.name,
          academicSession: targetSessionId,
        });
        if (!existingFs) {
          let calculatedTotal = 0;
          const formattedHeads = fsInput.heads.map((h) => {
            const amt = parseFloat(h.amount) || 0;
            const freq = parseInt(h.frequency) || 1;
            calculatedTotal += amt * freq;
            return { name: h.name.trim(), amount: amt, frequency: freq };
          });
          await FeeStructure.create({
            school: schoolId,
            className: targetClass.name,
            academicSession: targetSessionId,
            billingCycle: fsInput.billingCycle || 'MONTHLY',
            totalAnnualFee: fsInput.totalAnnualFee || calculatedTotal,
            heads: formattedHeads,
          });
        }
      }
    }

    const student = await Student.create({
      school: schoolId,
      classRoom: classId,
      academicSession: targetSessionId || null,
      admissionNo: finalAdmissionNo,
      rollNo: finalRollNo,
      firstName: finalFirstName,
      lastName: finalLastName,
      gender: gender || 'MALE',
      dob: dob ? new Date(dob) : null,
      bloodGroup: bloodGroup || '',
      aadharNo: aadharNo ? String(aadharNo).replace(/\D/g, '').slice(0, 12) : '',
      category: category || 'GENERAL',
      nationality: nationality || 'Indian',
      photo: photo || null,
      parentName: finalParentName,
      fatherOccupation: fatherOccupation || '',
      motherName: motherName || '',
      motherOccupation: motherOccupation || '',
      parentPhone: finalParentPhone,
      secondaryPhone: secondaryPhone || '',
      email: email ? email.toLowerCase().trim() : '',
      address: address || '',
      previousSchool: previousSchool || req.body.lastSchool || '',
      previousBoard: previousBoard || req.body.lastClass || '',
      previousMarks: previousMarks || req.body.lastDetails || req.body.lastPercentage || '',
      lastClass: req.body.lastClass || previousBoard || '',
      lastSchool: req.body.lastSchool || previousSchool || '',
      lastDetails: req.body.lastDetails || req.body.lastPercentage || previousMarks || '',
      hasTC: Boolean(hasTC),
      healthNotes: healthNotes || '',
      documentsChecked: typeof documentsChecked === 'object' ? JSON.stringify(documentsChecked) : documentsChecked || '[]',
      declarationAccepted: declarationAccepted !== undefined ? Boolean(declarationAccepted) : true,
      status: status || 'ACTIVE',
    });

    const populated = await Student.findById(student._id)
      .populate('classRoom', 'name section')
      .populate('academicSession', 'name');

    res.status(201).json({
      success: true,
      message: 'Student admitted successfully!',
      data: populated,
    });
  } catch (error) {
    next(error);
  }
};

// Update Student
export const updateStudent = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;

    if (!id || id === 'undefined' || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    const updateData = { ...req.body };

    if (updateData.classId) {
      updateData.classRoom = updateData.classId;
      delete updateData.classId;
    }
    if (updateData.academicSessionId) {
      updateData.academicSession = updateData.academicSessionId;
      delete updateData.academicSessionId;
    }
    if (updateData.dob) {
      updateData.dob = new Date(updateData.dob);
    }
    if (typeof updateData.documentsChecked === 'object') {
      updateData.documentsChecked = JSON.stringify(updateData.documentsChecked);
    }
    if (updateData.aadharNo !== undefined) {
      updateData.aadharNo = String(updateData.aadharNo).replace(/\D/g, '').slice(0, 12);
    }

    const updated = await Student.findOneAndUpdate(
      { _id: id, school: schoolId },
      updateData,
      { new: true }
    )
      .populate('classRoom', 'name section')
      .populate('academicSession', 'name');

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Student details updated successfully',
      data: updated,
    });
  } catch (error) {
    next(error);
  }
};

// Delete Student
export const deleteStudent = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;

    if (!id || id === 'undefined' || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    const student = await Student.findOneAndDelete({ _id: id, school: schoolId });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    // Clean up fee payments
    await FeePayment.deleteMany({ student: id });

    res.status(200).json({ success: true, message: 'Student and related fee records deleted successfully' });
  } catch (error) {
    next(error);
  }
};

// 1-Click Approve Pending Admission
export const approveStudent = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;

    if (!id || id === 'undefined' || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    const student = await Student.findOneAndUpdate(
      { _id: id, school: schoolId, status: 'PENDING' },
      { status: 'ACTIVE' },
      { new: true }
    )
      .populate('classRoom', 'name section')
      .populate('academicSession', 'name');

    if (!student) {
      return res.status(404).json({ success: false, message: 'Pending student record not found' });
    }

    res.status(200).json({
      success: true,
      message: `Admission approved! Student ${student.firstName} ${student.lastName} is now ACTIVE.`,
      data: student,
    });
  } catch (error) {
    next(error);
  }
};

// Get Full Student 4-Tab Profile (Overview, Fees Ledger, Academics, ID Card)
export const getStudentProfile = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;

    if (!id || id === 'undefined' || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    const [student, payments, school] = await Promise.all([
      Student.findOne({ _id: id, school: schoolId })
        .populate({
          path: 'classRoom',
          populate: { path: 'classTeacher', select: 'name email phone designation' },
        })
        .populate('academicSession'),
      FeePayment.find({ school: schoolId, student: id }).sort({ paymentDate: -1 }),
      School.findById(schoolId).select('name logo phone email address admissionPrefix code chargeAdmissionFeeOnPromotion'),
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

    // Fetch subjects assigned to this classroom
    let subjects = [];
    if (student.classRoom) {
      subjects = await SubjectAssignment.find({
        school: schoolId,
        classRoom: student.classRoom._id,
      })
        .populate('subject', 'name code')
        .populate('staff', 'name designation phone');
    }

    const formattedPayments = payments.map((p) => {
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
      const prevStructure = prevClassBase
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
        feeStructure: prevStructure,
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

    const ledger = computeStudentFeeLedger({ student, feeStructure, payments: ledgerPayments, school });

    // Check if logged-in user is Class Teacher of this student
    let isClassTeacher = false;
    if (student.classRoom?.classTeacher) {
      const ctEmail = (student.classRoom.classTeacher.email || '').toLowerCase().trim();
      const ctPhone = (student.classRoom.classTeacher.phone || '').trim();
      const uEmail = (req.user?.email || '').toLowerCase().trim();
      const uPhone = (req.user?.phone || '').trim();
      if ((ctEmail && uEmail && ctEmail === uEmail) || (ctPhone && uPhone && ctPhone === uPhone)) {
        isClassTeacher = true;
      }
    }

    const fees = {
      ...ledger,
      promotionHistory,
      payments: formattedPayments,
      feeStructure,
    };

    const academics = {
      classTeacher: student.classRoom?.classTeacher
        ? {
            name: student.classRoom.classTeacher.name,
            email: student.classRoom.classTeacher.email,
            phone: student.classRoom.classTeacher.phone,
            designation: student.classRoom.classTeacher.designation,
          }
        : null,
      subjects: subjects.map((sub) => ({
        id: sub._id.toString(),
        subject: sub.subject,
        staff: sub.staff,
        periodsPerWeek: sub.periodsPerWeek || 0,
      })),
    };

    const idCard = {
      schoolName: school?.name || 'School ERP',
      schoolAddress: school?.address || '',
      photo: student.photo || '',
      studentName: `${student.firstName} ${student.lastName}`.trim(),
      className: student.classRoom ? `${student.classRoom.name} - ${student.classRoom.section}` : 'N/A',
      rollNo: student.rollNo,
      admissionNo: student.admissionNo,
      dob: student.dob ? new Date(student.dob).toLocaleDateString() : 'N/A',
      parentPhone: student.parentPhone,
    };

    res.status(200).json({
      success: true,
      data: {
        student,
        isClassTeacher,
        promotionHistory,
        school,
        feeStructure,
        payments: formattedPayments,
        ledger: {
          totalAnnualFee: ledger.totalAnnualFee,
          dueTillDate: ledger.dueTillDate,
          totalPaid: ledger.totalPaid,
          pendingDue: ledger.pendingDue,
          balanceDue: ledger.balanceDue,
          isFullyPaid: ledger.isFullyPaid,
        },
        fees,
        academics,
        idCard,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Get single Student by ID
export const getStudentById = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;

    if (!id || id === 'undefined' || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    const student = await Student.findOne({ _id: id, school: schoolId })
      .populate('classRoom')
      .populate('academicSession');

    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    res.status(200).json({
      success: true,
      data: student,
    });
  } catch (error) {
    next(error);
  }
};

const canUserPromoteForClass = (user, classDoc) => {
  if (!user) return false;
  if (['SUPER_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL'].includes(user.role)) {
    return true;
  }
  if (['STAFF', 'TEACHER'].includes(user.role) && classDoc?.classTeacher) {
    const ctEmail = (classDoc.classTeacher.email || '').toLowerCase().trim();
    const ctPhone = (classDoc.classTeacher.phone || '').trim();
    const uEmail = (user.email || '').toLowerCase().trim();
    const uPhone = (user.phone || '').trim();
    return Boolean((ctEmail && uEmail && ctEmail === uEmail) || (ctPhone && uPhone && ctPhone === uPhone));
  }
  return false;
};

// Promote Student to Next Class (e.g. LKG -> UKG) - Allowed for School Owner, Principal, or Class Teacher
export const promoteStudent = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;
    const {
      targetClassId,
      targetSessionId,
      rollNo,
      promotionDate,
    } = req.body;

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }
    if (!targetClassId || !mongoose.Types.ObjectId.isValid(targetClassId)) {
      return res.status(400).json({ success: false, message: 'Target class is required.' });
    }

    const [student, targetClass, activeSession] = await Promise.all([
      Student.findOne({ _id: id, school: schoolId }).populate({
        path: 'classRoom',
        select: 'name section classTeacher',
        populate: { path: 'classTeacher', select: 'name email phone' },
      }),
      ClassRoom.findOne({ _id: targetClassId, school: schoolId }).lean(),
      AcademicSession.findOne({ school: schoolId, isActive: true }).lean(),
    ]);

    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }
    if (!canUserPromoteForClass(req.user, student.classRoom)) {
      return res.status(403).json({
        success: false,
        message: 'Only School Owner, Principal, or the Class Teacher can promote this student.',
      });
    }
    if (!targetClass) {
      return res.status(404).json({ success: false, message: 'Target class not found' });
    }
    if (student.classRoom?._id?.toString() === targetClass._id.toString()) {
      return res.status(400).json({
        success: false,
        message: 'Student is already in the selected class. Choose the next class to promote.',
      });
    }

    const resolvedSessionId =
      targetSessionId && mongoose.Types.ObjectId.isValid(targetSessionId)
        ? targetSessionId
        : activeSession?._id || student.academicSession || null;

    let finalRollNo = rollNo ? String(rollNo).trim() : '';
    if (!finalRollNo) {
      const studentsInTarget = await Student.find({
        school: schoolId,
        classRoom: targetClass._id,
        status: { $ne: 'DELETED' },
      })
        .select('rollNo')
        .lean();
      let maxRoll = 0;
      for (const s of studentsInTarget) {
        const n = parseInt(s.rollNo, 10);
        if (!isNaN(n) && n > maxRoll) maxRoll = n;
      }
      finalRollNo = String(maxRoll + 1);
    }

    const previousClassLabel = student.classRoom
      ? `${student.classRoom.name}${student.classRoom.section ? ` - ${student.classRoom.section}` : ''}`
      : student.lastClass || '';
    const promoTimestamp = promotionDate ? new Date(promotionDate) : new Date();
    const targetClassLabel = formatClassLabel(targetClass);

    // Snapshot previous class fee clearance before shifting classRoom
    const prevSessionId = student.academicSession || resolvedSessionId;
    const prevClassNameBase = student.classRoom?.name || previousClassLabel.split(' - ')[0].trim();
    const [prevFeeStructure, studentPayments, schoolDoc] = await Promise.all([
      prevClassNameBase && prevSessionId
        ? FeeStructure.findOne({
            school: schoolId,
            academicSession: prevSessionId,
            className: prevClassNameBase,
          }).lean()
        : Promise.resolve(null),
      FeePayment.find({ school: schoolId, student: student._id }).lean(),
      School.findById(schoolId).select('chargeAdmissionFeeOnPromotion').lean(),
    ]);

    const prevPaymentsForClass = filterPaymentsForCurrentClass({
      student,
      payments: studentPayments,
      targetSessionId: prevSessionId,
    });
    const previousFeeSummary = buildPreviousClassFeeSummary({
      student,
      fromClassId: student.classRoom?._id || student.classRoom,
      fromClassName: previousClassLabel,
      beforeDate: promoTimestamp,
      payments: prevPaymentsForClass,
      feeStructure: prevFeeStructure,
      school: schoolDoc,
    });

    if (!Array.isArray(student.promotionHistory)) {
      student.promotionHistory = [];
    }
    student.promotionHistory.push({
      fromClassId: student.classRoom?._id || null,
      fromClassName: previousClassLabel,
      fromRollNo: student.rollNo || '',
      toClassId: targetClass._id,
      toClassName: targetClassLabel,
      toRollNo: finalRollNo,
      academicSession: resolvedSessionId,
      promotedAt: promoTimestamp,
      promotedBy: req.user?._id || null,
      promotedByName: req.user?.name || '',
      previousFeeSummary,
    });

    student.lastClass = previousClassLabel;
    student.promotedFromClass = previousClassLabel;
    student.promotedAt = promoTimestamp;
    student.isPromoted = true;
    student.classRoom = targetClass._id;
    student.academicSession = resolvedSessionId;
    student.rollNo = finalRollNo;
    student.chargeAdmissionFeeOnPromotion = null; // Strictly follow School Settings YES/NO

    await student.save();

    res.status(200).json({
      success: true,
      message: `${student.firstName} promoted from ${previousClassLabel || 'previous class'} to ${targetClass.name} - ${targetClass.section} (Roll #${finalRollNo}).`,
      data: student,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({
        success: false,
        message: 'Roll Number already exists in the selected target class. Please provide a different Roll No.',
      });
    }
    next(error);
  }
};

// Bulk Promote Entire Class Students (e.g. all LKG students -> UKG)
export const promoteClassStudents = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { classId } = req.params;
    const { targetClassId, targetSessionId, studentIds } = req.body;

    if (!classId || !mongoose.Types.ObjectId.isValid(classId)) {
      return res.status(404).json({ success: false, message: 'Source class not found' });
    }
    if (!targetClassId || !mongoose.Types.ObjectId.isValid(targetClassId)) {
      return res.status(400).json({ success: false, message: 'Target class is required.' });
    }
    if (String(classId) === String(targetClassId)) {
      return res.status(400).json({
        success: false,
        message: 'Source and target class cannot be the same.',
      });
    }

    const [sourceClass, targetClass, activeSession] = await Promise.all([
      ClassRoom.findOne({ _id: classId, school: schoolId })
        .populate('classTeacher', 'name email phone')
        .lean(),
      ClassRoom.findOne({ _id: targetClassId, school: schoolId }).lean(),
      AcademicSession.findOne({ school: schoolId, isActive: true }).lean(),
    ]);

    if (!sourceClass) {
      return res.status(404).json({ success: false, message: 'Source class not found' });
    }
    if (!canUserPromoteForClass(req.user, sourceClass)) {
      return res.status(403).json({
        success: false,
        message: 'Only School Owner, Principal, or this class\'s Class Teacher can promote students.',
      });
    }
    if (!targetClass) {
      return res.status(404).json({ success: false, message: 'Target class not found' });
    }

    const studentFilter = {
      school: schoolId,
      classRoom: sourceClass._id,
      status: 'ACTIVE',
    };
    if (Array.isArray(studentIds) && studentIds.length > 0) {
      studentFilter._id = { $in: studentIds.filter((sid) => mongoose.Types.ObjectId.isValid(sid)) };
    }

    const studentsToPromote = await Student.find(studentFilter).sort({ rollNo: 1, createdAt: 1 });
    if (studentsToPromote.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No active students selected to promote in this class.',
      });
    }

    const resolvedSessionId =
      targetSessionId && mongoose.Types.ObjectId.isValid(targetSessionId)
        ? targetSessionId
        : activeSession?._id || null;

    const existingInTarget = await Student.find({
      school: schoolId,
      classRoom: targetClass._id,
      status: { $ne: 'DELETED' },
    })
      .select('rollNo')
      .lean();
    let maxRoll = 0;
    for (const s of existingInTarget) {
      const n = parseInt(s.rollNo, 10);
      if (!isNaN(n) && n > maxRoll) maxRoll = n;
    }

    const previousClassLabel = `${sourceClass.name}${sourceClass.section ? ` - ${sourceClass.section}` : ''}`;
    const targetClassLabel = formatClassLabel(targetClass);
    const promoTimestamp = new Date();
    let nextRoll = maxRoll + 1;

    const batchIds = studentsToPromote.map((s) => s._id);
    const prevSessLookup = resolvedSessionId || studentsToPromote[0]?.academicSession || null;
    const [sourceFeeStructure, allBatchPayments, schoolDoc] = await Promise.all([
      prevSessLookup
        ? FeeStructure.findOne({
            school: schoolId,
            academicSession: prevSessLookup,
            className: sourceClass.name,
          }).lean()
        : Promise.resolve(null),
      FeePayment.find({ school: schoolId, student: { $in: batchIds } }).lean(),
      School.findById(schoolId).select('chargeAdmissionFeeOnPromotion').lean(),
    ]);

    const paymentsByStudent = new Map();
    for (const p of allBatchPayments) {
      const sid = p.student.toString();
      if (!paymentsByStudent.has(sid)) paymentsByStudent.set(sid, []);
      paymentsByStudent.get(sid).push(p);
    }

    await Promise.all(
      studentsToPromote.map((st, idx) => {
        const sPayments = paymentsByStudent.get(st._id.toString()) || [];
        const sPrevPayments = filterPaymentsForCurrentClass({
          student: { ...st.toObject(), classRoom: sourceClass },
          payments: sPayments,
          targetSessionId: st.academicSession || prevSessLookup,
        });
        const previousFeeSummary = buildPreviousClassFeeSummary({
          student: st,
          fromClassId: sourceClass._id,
          fromClassName: previousClassLabel,
          beforeDate: promoTimestamp,
          payments: sPrevPayments,
          feeStructure: sourceFeeStructure,
          school: schoolDoc,
        });
        const assignedRoll = String(nextRoll + idx);

        if (!Array.isArray(st.promotionHistory)) {
          st.promotionHistory = [];
        }
        st.promotionHistory.push({
          fromClassId: sourceClass._id,
          fromClassName: previousClassLabel,
          fromRollNo: st.rollNo || '',
          toClassId: targetClass._id,
          toClassName: targetClassLabel,
          toRollNo: assignedRoll,
          academicSession: resolvedSessionId || st.academicSession || null,
          promotedAt: promoTimestamp,
          promotedBy: req.user?._id || null,
          promotedByName: req.user?.name || '',
          previousFeeSummary,
        });

        st.lastClass = previousClassLabel;
        st.promotedFromClass = previousClassLabel;
        st.promotedAt = promoTimestamp;
        st.isPromoted = true;
        st.classRoom = targetClass._id;
        if (resolvedSessionId) st.academicSession = resolvedSessionId;
        st.rollNo = assignedRoll;
        st.chargeAdmissionFeeOnPromotion = null;
        return st.save();
      })
    );

    res.status(200).json({
      success: true,
      count: studentsToPromote.length,
      message: `${studentsToPromote.length} student${studentsToPromote.length > 1 ? 's' : ''} promoted from ${previousClassLabel} to ${targetClass.name} - ${targetClass.section}.`,
    });
  } catch (error) {
    next(error);
  }
};
