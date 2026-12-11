import {
  Student,
  Staff,
  StaffApplication,
  ClassRoom,
  Subject,
  AcademicSession,
  SchoolSubscription,
  FeePayment,
} from '../models/index.js';
import { getSchoolId } from '../utils/schoolHelper.js';

// School Admin Mobile App Dashboard Stats
export const getSchoolDashboardStats = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);

    // Start of today
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const activeSubPromise = req.subscription
      ? Promise.resolve(req.subscription)
      : SchoolSubscription.findOne({ school: schoolId })
          .sort({ createdAt: -1 })
          .populate('plan')
          .lean();

    const [
      totalStudents,
      pendingAdmissions,
      totalStaff,
      pendingStaff,
      totalClasses,
      totalSubjects,
      activeSession,
      activeSubscription,
      todayPayments,
      recentStudentsDocs,
      classesDocs,
    ] = await Promise.all([
      Student.countDocuments({ school: schoolId, status: 'ACTIVE' }),
      Student.countDocuments({ school: schoolId, status: 'PENDING' }),
      Staff.countDocuments({ school: schoolId, status: 'ACTIVE' }),
      StaffApplication.countDocuments({ school: schoolId, status: 'PENDING' }),
      ClassRoom.countDocuments({ school: schoolId }),
      Subject.countDocuments({ school: schoolId }),
      AcademicSession.findOne({ school: schoolId, isActive: true }).lean(),
      activeSubPromise,
      FeePayment.find({
        school: schoolId,
        paymentDate: { $gte: startOfToday },
      })
        .select('amountPaid')
        .lean(),
      Student.find({ school: schoolId })
        .select('firstName lastName admissionNo rollNo status classRoom createdAt isPromoted promotedFromClass')
        .sort({ createdAt: -1 })
        .limit(5)
        .populate('classRoom', 'name section')
        .lean(),
      ClassRoom.find({ school: schoolId })
        .select('name section capacity roomNumber classTeacher')
        .populate('classTeacher', 'name')
        .limit(6)
        .lean(),
    ]);

    let subData = null;
    let isSubActive = false;
    if (activeSubscription) {
      const isExpired =
        activeSubscription.status === 'EXPIRED' ||
        new Date(activeSubscription.endDate) < new Date();
      subData = {
        ...activeSubscription,
        isExpired,
        status: isExpired ? 'EXPIRED' : activeSubscription.status,
      };
      isSubActive = !isExpired && activeSubscription.status !== 'CANCELLED';
      if (isExpired && activeSubscription.status !== 'EXPIRED') {
        SchoolSubscription.updateOne({ _id: activeSubscription._id }, { status: 'EXPIRED' }).exec();
      }
    }

    const todayFeeCollection = todayPayments.reduce((sum, p) => sum + (p.amountPaid || 0), 0);

    const recentStudents = recentStudentsDocs.map((s) => ({
      ...s,
      id: s._id.toString(),
    }));

    // Single aggregate for class student counts instead of N+1 queries
    const classIds = classesDocs.map((cls) => cls._id);
    const classCountsAgg = classIds.length
      ? await Student.aggregate([
          { $match: { classRoom: { $in: classIds } } },
          { $group: { _id: '$classRoom', count: { $sum: 1 } } },
        ])
      : [];
    const countMap = new Map(classCountsAgg.map((row) => [row._id.toString(), row.count]));

    const classes = classesDocs.map((cls) => ({
      ...cls,
      id: cls._id.toString(),
      _count: { students: countMap.get(cls._id.toString()) || 0 },
    }));

    res.status(200).json({
      success: true,
      data: {
        totalStudents,
        pendingAdmissions,
        totalStaff,
        pendingStaff,
        totalClasses,
        totalSubjects,
        activeSession,
        subscription: subData,
        isSubscriptionActive: isSubActive,
        todayFeeCollection,
        todayTransactionsCount: todayPayments.length,
        recentStudents,
        classes,
      },
    });
  } catch (error) {
    next(error);
  }
};
