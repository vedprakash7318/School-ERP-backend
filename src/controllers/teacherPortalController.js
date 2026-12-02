import {
  ClassRoom,
  SubjectAssignment,
  Student,
  School,
  StaffAttendance,
  AttendanceCalendarDay,
} from '../models/index.js';
import { getSchoolId } from '../utils/schoolHelper.js';
import {
  resolveStaffForUser,
  getTodayIST,
  isSundayDate,
} from './attendanceController.js';

// 1. Teacher / Staff Portal Overview: Profile, Class Teacher Classes, Assigned Subjects, Today's Attendance
export const getTeacherPortalOverview = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const staff = await resolveStaffForUser(schoolId, req.user);

    if (!staff) {
      return res.status(404).json({
        success: false,
        message: 'No staff profile is linked to your account.',
      });
    }

    const today = getTodayIST();
    const sunday = isSundayDate(today);

    const [classTeacherDocs, subjectAssignments, todayRecord, override, school] = await Promise.all([
      ClassRoom.find({ school: schoolId, classTeacher: staff._id }).lean(),
      SubjectAssignment.find({ school: schoolId, staff: staff._id })
        .populate('classRoom', 'name section roomNo')
        .populate('subject', 'name code type')
        .lean(),
      StaffAttendance.findOne({ school: schoolId, staff: staff._id, date: today }).lean(),
      AttendanceCalendarDay.findOne({ school: schoolId, date: today }).lean(),
      School.findById(schoolId).select('attendanceSettings').lean(),
    ]);

    const classTeacherOf = await Promise.all(
      classTeacherDocs.map(async (cls) => {
        const studentCount = await Student.countDocuments({
          school: schoolId,
          classRoom: cls._id,
          status: 'ACTIVE',
        });
        return {
          id: cls._id.toString(),
          name: cls.name,
          section: cls.section,
          roomNo: cls.roomNo || '',
          studentCount,
        };
      })
    );

    let dayStatus = 'WORKING_DAY';
    if (override?.dayType === 'HOLIDAY') dayStatus = 'HOLIDAY';
    else if (sunday && override?.dayType !== 'WORKING_SUNDAY') dayStatus = 'SUNDAY_OFF';
    else if (sunday && override?.dayType === 'WORKING_SUNDAY') dayStatus = 'WORKING_SUNDAY';

    const attSettings = school?.attendanceSettings || {};

    res.status(200).json({
      success: true,
      data: {
        staff: {
          id: staff._id.toString(),
          name: staff.name,
          employeeCode: staff.employeeCode,
          designation: staff.designation,
          department: staff.department,
          qualification: staff.qualification,
          phone: staff.phone,
          email: staff.email,
          joiningDate: staff.joiningDate,
          status: staff.status,
          hasRegisteredDevice: Boolean(staff.registeredDeviceId),
          registeredDeviceLabel: staff.registeredDeviceLabel || null,
          deviceBoundAt: staff.deviceBoundAt || null,
        },
        classTeacherOf,
        assignedSubjects: subjectAssignments.map((a) => ({
          id: a._id.toString(),
          classRoom: a.classRoom
            ? {
                id: a.classRoom._id.toString(),
                name: a.classRoom.name,
                section: a.classRoom.section,
                roomNo: a.classRoom.roomNo || '',
              }
            : null,
          subject: a.subject
            ? {
                id: a.subject._id.toString(),
                name: a.subject.name,
                code: a.subject.code || '',
                type: a.subject.type || 'CORE',
              }
            : null,
        })),
        todayAttendance: {
          date: today,
          dayStatus,
          overrideTitle: override?.title || '',
          marked: Boolean(todayRecord),
          record: todayRecord
            ? {
                status: todayRecord.status,
                checkInTime: todayRecord.checkInTime,
                distanceMeters: todayRecord.distanceMeters,
                markType: todayRecord.markType,
              }
            : null,
        },
        attendanceConfig: {
          isConfigured: attSettings.latitude != null && attSettings.longitude != null,
          latitude: attSettings.latitude ?? null,
          longitude: attSettings.longitude ?? null,
          radiusMeters: attSettings.radiusMeters ?? 50,
          locationName: attSettings.locationName || '',
          enforceSingleDevice: attSettings.enforceSingleDevice !== false,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// 2. Class Teacher: Get Students of Assigned Class(es)
export const getMyClassStudents = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const staff = await resolveStaffForUser(schoolId, req.user);

    if (!staff) {
      return res.status(404).json({ success: false, message: 'Staff profile not found.' });
    }

    const myClasses = await ClassRoom.find({
      school: schoolId,
      classTeacher: staff._id,
    }).lean();

    if (myClasses.length === 0) {
      return res.status(200).json({
        success: true,
        data: { classes: [], students: [] },
      });
    }

    const myClassIds = myClasses.map((c) => c._id.toString());
    const requestedClassId = req.query.classId || '';

    if (requestedClassId && !myClassIds.includes(requestedClassId)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: You are not the Class Teacher of the requested class.',
      });
    }

    const filterClassIds = requestedClassId ? [requestedClassId] : myClassIds;
    const search = (req.query.search || '').trim();

    const query = {
      school: schoolId,
      classRoom: { $in: filterClassIds },
      status: 'ACTIVE',
    };

    if (search) {
      const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escapedSearch, 'i');
      query.$or = [
        { firstName: regex },
        { lastName: regex },
        { admissionNo: regex },
        { rollNo: regex },
        { parentName: regex },
        { parentPhone: regex },
      ];
    }

    const students = await Student.find(query)
      .populate('classRoom', 'name section')
      .sort({ rollNo: 1, firstName: 1 })
      .lean();

    res.status(200).json({
      success: true,
      data: {
        classes: myClasses.map((c) => ({
          id: c._id.toString(),
          name: c.name,
          section: c.section,
        })),
        students: students.map((s) => ({
          ...s,
          id: s._id.toString(),
        })),
      },
    });
  } catch (error) {
    next(error);
  }
};

// 3. Class Teacher: Update Student Details in Their Assigned Class
export const updateMyClassStudent = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const staff = await resolveStaffForUser(schoolId, req.user);

    if (!staff) {
      return res.status(404).json({ success: false, message: 'Staff profile not found.' });
    }

    const { studentId } = req.params;
    const student = await Student.findOne({ _id: studentId, school: schoolId });

    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found.' });
    }

    const isClassTeacher = await ClassRoom.exists({
      _id: student.classRoom,
      school: schoolId,
      classTeacher: staff._id,
    });

    if (!isClassTeacher) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Only the assigned Class Teacher can update students in this class.',
      });
    }

    const allowedFields = [
      'firstName',
      'lastName',
      'rollNo',
      'gender',
      'dob',
      'bloodGroup',
      'category',
      'parentName',
      'motherName',
      'parentPhone',
      'secondaryPhone',
      'email',
      'address',
      'healthNotes',
    ];

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        student[field] = req.body[field];
      }
    }

    await student.save();
    const populated = await Student.findById(student._id)
      .populate('classRoom', 'name section')
      .lean();

    res.status(200).json({
      success: true,
      message: `Student ${student.firstName} ${student.lastName} updated successfully.`,
      data: {
        ...populated,
        id: populated._id.toString(),
      },
    });
  } catch (error) {
    next(error);
  }
};
