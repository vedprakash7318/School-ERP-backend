import express from 'express';
import { authenticate, authorize, checkActiveSubscription } from '../middleware/authMiddleware.js';
import { responseCacheMiddleware } from '../utils/serverCache.js';
import { getSchoolDashboardStats } from '../controllers/schoolDashboardController.js';

// Academic Sessions
import {
  getSessions,
  createSession,
  activateSession,
  deleteSession,
} from '../controllers/academicSessionController.js';

// Fee Management
import {
  getFeeStructures,
  getFeeStructureById,
  saveFeeStructure,
  deleteFeeStructure,
  collectFee,
  getFeeReceipts,
  getReceiptDetails,
  getStudentFeeLedger,
  getPaymentMethods,
  createPaymentMethod,
  updatePaymentMethod,
  deletePaymentMethod,
} from '../controllers/feeController.js';

// Staff & HR
import {
  getStaffList,
  getStaffById,
  createStaff,
  updateStaff,
  updateStaffPassword,
  deleteStaff,
  getStaffApplications,
  approveStaffApplication,
  rejectStaffApplication,
  getDesignationsAndDepartments,
  createDesignation,
  createDepartment,
} from '../controllers/staffController.js';

// Classes & Subjects
import {
  getClasses,
  getClassById,
  createClass,
  updateClass,
  deleteClass,
} from '../controllers/classController.js';
import {
  getSubjects,
  getSubjectById,
  createSubject,
  updateSubject,
  deleteSubject,
} from '../controllers/subjectController.js';
import {
  getAssignments,
  assignSubject,
  removeAssignment,
} from '../controllers/assignmentController.js';

// Students
import {
  getStudents,
  getStudentById,
  getAdmissionMeta,
  createStudent,
  updateStudent,
  deleteStudent,
  approveStudent,
  getStudentProfile,
  promoteStudent,
  promoteClassStudents,
} from '../controllers/studentController.js';

// Settings & Branding
import {
  getSchoolSettings,
  updateSchoolSettings,
  changeAdminPassword,
  getSchoolUsers,
  createSchoolUser,
  updateSchoolPrincipal,
} from '../controllers/schoolSettingsController.js';

// Geo-Fenced Staff Attendance & Holiday Calendar
import {
  getAttendanceConfig,
  updateAttendanceConfig,
  markSelfAttendance,
  getMonthlyAttendanceCalendar,
  setCalendarDayOverride,
  getDailyStaffAttendance,
  adminMarkStaffAttendance,
  resetStaffDevice,
  checkOutAllStaff,
} from '../controllers/attendanceController.js';

// Teacher / Staff Self-Service Portal
import {
  getTeacherPortalOverview,
  getMyClassStudents,
  updateMyClassStudent,
} from '../controllers/teacherPortalController.js';

const router = express.Router();

// Apply School Admin / Principal / Teacher authentication
router.use(authenticate, authorize('PRINCIPAL', 'SCHOOL_ADMIN', 'SUPER_ADMIN', 'STAFF', 'TEACHER'));

// Subscription enforcement (Read-only for GET; Mutations blocked if subscription is expired)
router.use(checkActiveSubscription);

// Per-school read-through RAM cache (automatically invalidated on any write)
router.use(responseCacheMiddleware({ ttlMs: 45000 }));

// Dashboard stats (always accessible)
router.get('/dashboard', getSchoolDashboardStats);

// Settings & Profile
router.get('/settings', getSchoolSettings);
router.put('/settings', updateSchoolSettings);
router.put('/settings/password', changeAdminPassword);
router.get('/settings/users', getSchoolUsers);
router.post('/settings/users', createSchoolUser);
router.put('/settings/principal', updateSchoolPrincipal);

// Academic Sessions
router.get('/sessions', getSessions);
router.post('/sessions', createSession);
router.patch('/sessions/:id/activate', activateSession);
router.delete('/sessions/:id', deleteSession);

// Student management
router.get('/students', getStudents);
router.get('/students/admission-meta', getAdmissionMeta);
router.post('/students', createStudent);
router.get('/students/:id/profile', getStudentProfile);
router.get('/students/:id', getStudentById);
router.put('/students/:id', updateStudent);
router.patch('/students/:id/approve', approveStudent);
router.post('/students/:id/promote', promoteStudent);
router.delete('/students/:id', deleteStudent);

// Fee structures & accounting
router.get('/fee-structures', getFeeStructures);
router.get('/fee-structures/:id', getFeeStructureById);
router.post('/fee-structures', saveFeeStructure);
router.put('/fee-structures/:id', saveFeeStructure);
router.delete('/fee-structures/:id', deleteFeeStructure);
router.post('/fees/collect', collectFee);
router.get('/fees/receipts', getFeeReceipts);
router.get('/fees/receipts/:id', getReceiptDetails);
router.get('/fees/student-ledger/:studentId', getStudentFeeLedger);
router.get('/payment-methods', getPaymentMethods);
router.post('/payment-methods', createPaymentMethod);
router.put('/payment-methods/:methodId', updatePaymentMethod);
router.delete('/payment-methods/:methodId', deletePaymentMethod);

// Staff & HR
router.get('/staff', getStaffList);
router.get('/staff/:id', getStaffById);
router.post('/staff', createStaff);
router.put('/staff/:id', updateStaff);
router.put('/staff/:id/password', updateStaffPassword);
router.delete('/staff/:id', deleteStaff);
router.get('/staff/applications', getStaffApplications);
router.post('/staff/applications/:id/approve', approveStaffApplication);
router.post('/staff/applications/:id/reject', rejectStaffApplication);
router.get('/designations', getDesignationsAndDepartments);
router.post('/designations', createDesignation);
router.post('/departments', createDepartment);

// Classes
router.get('/classes', getClasses);
router.get('/classes/:id', getClassById);
router.post('/classes', createClass);
router.put('/classes/:id', updateClass);
router.delete('/classes/:id', deleteClass);
router.post('/classes/:classId/promote-students', promoteClassStudents);

// Subject assignments (placed before /subjects/:id so 'assignments' is not treated as :id)
router.get('/subjects/assignments', getAssignments);
router.post('/subjects/assign', assignSubject);
router.delete('/subjects/assignments/:id', removeAssignment);

// Subjects
router.get('/subjects', getSubjects);
router.get('/subjects/:id', getSubjectById);
router.post('/subjects', createSubject);
router.put('/subjects/:id', updateSubject);
router.delete('/subjects/:id', deleteSubject);

// Subject assignments
router.get('/assignments', getAssignments);
router.post('/assignments', assignSubject);
router.delete('/assignments/:id', removeAssignment);

// Geo-Fenced Staff Attendance & Holiday Calendar
router.get('/attendance/config', getAttendanceConfig);
router.put('/attendance/config', updateAttendanceConfig);
router.post('/attendance/mark-self', markSelfAttendance);
router.get('/attendance/calendar', getMonthlyAttendanceCalendar);
router.post('/attendance/calendar-override', setCalendarDayOverride);
router.get('/attendance/daily', getDailyStaffAttendance);
router.post('/attendance/admin-mark', adminMarkStaffAttendance);
router.post('/attendance/checkout-all', checkOutAllStaff);
router.post('/attendance/reset-device/:staffId', resetStaffDevice);

// Teacher / Staff Self-Service Portal
router.get('/teacher-portal/overview', getTeacherPortalOverview);
router.get('/teacher-portal/my-class-students', getMyClassStudents);
router.put('/teacher-portal/my-class-students/:studentId', updateMyClassStudent);

export default router;
