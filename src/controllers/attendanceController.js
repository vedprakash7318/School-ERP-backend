import {
  School,
  Staff,
  StaffAttendance,
  AttendanceCalendarDay,
} from '../models/index.js';
import { getSchoolId } from '../utils/schoolHelper.js';

export const getTodayIST = () => {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
};

export const isSundayDate = (dateStr) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
};

export const canManageAttendance = (user) => {
  if (!user) return false;
  if (['SUPER_ADMIN', 'SCHOOL_ADMIN'].includes(user.role)) return true;
  if (user.role === 'PRINCIPAL' && user.permissions?.attendance !== 'NONE') return true;
  return user.permissions?.attendance === 'WRITE';
};

export const resolveStaffForUser = async (schoolId, user) => {
  if (!user) return null;
  const cleanEmail = user.email ? user.email.toLowerCase().trim() : null;
  if (cleanEmail) {
    const byEmail = await Staff.findOne({ school: schoolId, email: cleanEmail });
    if (byEmail) return byEmail;
  }
  if (user.phone) {
    const byPhone = await Staff.findOne({ school: schoolId, phone: user.phone.trim() });
    if (byPhone) return byPhone;
  }
  return null;
};

const getDistanceMeters = (lat1, lon1, lat2, lon2) => {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// 1. Get Attendance Config (Geo-Fence & Device Policy)
export const getAttendanceConfig = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const school = await School.findById(schoolId)
      .select('name code attendanceSettings')
      .lean();

    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found' });
    }

    const settings = school.attendanceSettings || {};
    res.status(200).json({
      success: true,
      data: {
        latitude: settings.latitude ?? null,
        longitude: settings.longitude ?? null,
        radiusMeters: settings.radiusMeters ?? 50,
        locationName: settings.locationName || '',
        enforceSingleDevice: settings.enforceSingleDevice !== false,
        isConfigured: settings.latitude !== null && settings.longitude !== null,
        canManage: canManageAttendance(req.user),
      },
    });
  } catch (error) {
    next(error);
  }
};

// 2. Update Attendance Config (Admin / Permitted only)
export const updateAttendanceConfig = async (req, res, next) => {
  try {
    if (!canManageAttendance(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to update attendance settings.',
      });
    }

    const schoolId = getSchoolId(req);
    const { latitude, longitude, radiusMeters, locationName, enforceSingleDevice } = req.body;

    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({
        success: false,
        message: 'Valid latitude and longitude coordinates are required.',
      });
    }

    const radius = Math.max(10, Math.min(5000, Number(radiusMeters) || 50));

    const updated = await School.findByIdAndUpdate(
      schoolId,
      {
        attendanceSettings: {
          latitude: lat,
          longitude: lng,
          radiusMeters: radius,
          locationName: (locationName || '').trim(),
          enforceSingleDevice: enforceSingleDevice !== false,
        },
      },
      { new: true }
    ).select('attendanceSettings');

    res.status(200).json({
      success: true,
      message: `School attendance location saved (${radius}m radius).`,
      data: {
        ...updated.attendanceSettings,
        isConfigured: true,
        canManage: true,
      },
    });
  } catch (error) {
    next(error);
  }
};

// 3. Mark Own Attendance (Teacher / Staff with 50m Geo-Fence & Single-Device Lock)
export const markSelfAttendance = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { latitude, longitude, deviceId, deviceLabel } = req.body;

    const staff = await resolveStaffForUser(schoolId, req.user);
    if (!staff) {
      return res.status(404).json({
        success: false,
        message: 'No active staff profile linked to your login account.',
      });
    }
    if (staff.status !== 'ACTIVE') {
      return res.status(403).json({
        success: false,
        message: 'Your staff account is not active.',
      });
    }

    const today = getTodayIST();
    const month = today.slice(0, 7);

    // Check Holiday or Sunday rules
    const override = await AttendanceCalendarDay.findOne({ school: schoolId, date: today }).lean();
    if (override?.dayType === 'HOLIDAY') {
      return res.status(400).json({
        success: false,
        message: `Today is a Holiday${override.title ? ` (${override.title})` : ''}. Attendance is closed.`,
      });
    }
    if (isSundayDate(today) && override?.dayType !== 'WORKING_SUNDAY') {
      return res.status(400).json({
        success: false,
        message: 'Today is Sunday (Weekly Off). Attendance cannot be marked unless Admin enables this Sunday.',
      });
    }

    // Check if already marked today
    const existing = await StaffAttendance.findOne({
      school: schoolId,
      staff: staff._id,
      date: today,
    }).lean();

    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Your attendance for today (${today}) is already marked as ${existing.status}.`,
      });
    }

    // Check School Geo-Fence Configuration
    const school = await School.findById(schoolId).select('attendanceSettings').lean();
    const settings = school?.attendanceSettings;
    if (!settings || settings.latitude == null || settings.longitude == null) {
      return res.status(400).json({
        success: false,
        message: 'School attendance location is not configured yet. Please contact your School Admin.',
      });
    }

    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({
        success: false,
        message: 'GPS location is required to mark attendance. Please enable Location permission.',
      });
    }

    const distance = getDistanceMeters(lat, lng, settings.latitude, settings.longitude);
    const maxRadius = settings.radiusMeters || 50;

    if (distance > maxRadius) {
      return res.status(400).json({
        success: false,
        distanceMeters: Math.round(distance),
        maxRadius,
        message: `You are ${Math.round(distance)}m away from school. You must be within ${maxRadius}m to mark attendance.`,
      });
    }

    // Single-Device Enforcement
    const enforceDevice = settings.enforceSingleDevice !== false;
    const cleanDeviceId = (deviceId || '').trim();
    if (enforceDevice) {
      if (!cleanDeviceId) {
        return res.status(400).json({
          success: false,
          message: 'Device verification token missing. Please refresh and try again.',
        });
      }

      if (staff.registeredDeviceId && staff.registeredDeviceId !== cleanDeviceId) {
        return res.status(403).json({
          success: false,
          deviceLocked: true,
          message:
            'Your account is locked to another phone. Only 1 phone per staff is allowed. Contact Admin to reset your device.',
        });
      }

      const otherStaffWithDevice = await Staff.findOne({
        school: schoolId,
        _id: { $ne: staff._id },
        registeredDeviceId: cleanDeviceId,
      })
        .select('name employeeCode')
        .lean();

      if (otherStaffWithDevice) {
        return res.status(403).json({
          success: false,
          deviceLocked: true,
          message: `This phone is already registered to ${otherStaffWithDevice.name}. Only one person can mark attendance from a single phone.`,
        });
      }

      const otherAttendanceToday = await StaffAttendance.findOne({
        school: schoolId,
        date: today,
        deviceId: cleanDeviceId,
        staff: { $ne: staff._id },
      }).lean();

      if (otherAttendanceToday) {
        return res.status(403).json({
          success: false,
          deviceLocked: true,
          message: 'Attendance has already been marked from this phone today for another staff member.',
        });
      }

      if (!staff.registeredDeviceId) {
        await Staff.updateOne(
          { _id: staff._id },
          {
            registeredDeviceId: cleanDeviceId,
            registeredDeviceLabel: (deviceLabel || 'Mobile Browser').slice(0, 80),
            deviceBoundAt: new Date(),
          }
        );
      }
    }

    const record = await StaffAttendance.create({
      school: schoolId,
      staff: staff._id,
      user: req.user._id,
      date: today,
      month,
      status: 'PRESENT',
      checkInTime: new Date(),
      latitude: lat,
      longitude: lng,
      distanceMeters: Math.round(distance),
      deviceId: cleanDeviceId || null,
      markedBy: req.user._id,
      markType: 'SELF_GEO',
    });

    res.status(201).json({
      success: true,
      message: `Attendance marked Present (${Math.round(distance)}m from school).`,
      data: record,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({
        success: false,
        message: 'Attendance for today is already marked.',
      });
    }
    next(error);
  }
};

// 4. Get Monthly Calendar for a Staff Member (or Self)
export const getMonthlyAttendanceCalendar = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const today = getTodayIST();
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '')
      ? req.query.month
      : today.slice(0, 7);

    const canManage = canManageAttendance(req.user);
    let targetStaff = null;

    if (req.query.staffId && canManage) {
      targetStaff = await Staff.findOne({ _id: req.query.staffId, school: schoolId })
        .select('name employeeCode designation department phone email registeredDeviceId registeredDeviceLabel deviceBoundAt')
        .lean();
    } else {
      targetStaff = await resolveStaffForUser(schoolId, req.user);
      if (targetStaff) targetStaff = targetStaff.toObject();
    }

    if (!targetStaff) {
      return res.status(404).json({
        success: false,
        message: 'Staff profile not found.',
      });
    }

    const [attendanceRecords, overrides, school] = await Promise.all([
      StaffAttendance.find({
        school: schoolId,
        staff: targetStaff._id,
        month,
      }).lean(),
      AttendanceCalendarDay.find({
        school: schoolId,
        month,
      }).lean(),
      School.findById(schoolId).select('attendanceSettings').lean(),
    ]);

    const attMap = new Map(attendanceRecords.map((r) => [r.date, r]));
    const overrideMap = new Map(overrides.map((o) => [o.date, o]));

    const [yearNum, monthNum] = month.split('-').map(Number);
    const daysInMonth = new Date(yearNum, monthNum, 0).getDate();

    const days = [];
    const summary = {
      present: 0,
      absent: 0,
      halfDay: 0,
      leave: 0,
      holidays: 0,
      sundaysOff: 0,
      workingDays: 0,
    };

    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${month}-${String(d).padStart(2, '0')}`;
      const sunday = isSundayDate(dateStr);
      const override = overrideMap.get(dateStr) || null;
      const record = attMap.get(dateStr) || null;
      const isFuture = dateStr > today;

      let effectiveStatus = 'ABSENT';
      if (override?.dayType === 'HOLIDAY') {
        effectiveStatus = 'HOLIDAY';
        summary.holidays += 1;
      } else if (sunday && override?.dayType !== 'WORKING_SUNDAY') {
        effectiveStatus = 'SUNDAY_OFF';
        summary.sundaysOff += 1;
      } else {
        summary.workingDays += 1;
        if (record) {
          effectiveStatus = record.status;
          if (record.status === 'PRESENT') summary.present += 1;
          else if (record.status === 'HALF_DAY') summary.halfDay += 1;
          else if (record.status === 'LEAVE') summary.leave += 1;
          else summary.absent += 1;
        } else if (isFuture) {
          effectiveStatus = 'UPCOMING';
        } else {
          effectiveStatus = 'ABSENT';
          summary.absent += 1;
        }
      }

      days.push({
        date: dateStr,
        day: d,
        dayOfWeek: new Date(Date.UTC(yearNum, monthNum - 1, d)).getUTCDay(),
        isSunday: sunday,
        isWorkingSunday: sunday && override?.dayType === 'WORKING_SUNDAY',
        isHoliday: override?.dayType === 'HOLIDAY',
        holidayTitle: override?.title || '',
        effectiveStatus,
        record: record
          ? {
              status: record.status,
              checkInTime: record.checkInTime,
              distanceMeters: record.distanceMeters,
              markType: record.markType,
              remarks: record.remarks,
            }
          : null,
      });
    }

    res.status(200).json({
      success: true,
      data: {
        month,
        today,
        staff: {
          id: targetStaff._id.toString(),
          name: targetStaff.name,
          employeeCode: targetStaff.employeeCode,
          designation: targetStaff.designation,
          registeredDeviceId: targetStaff.registeredDeviceId || null,
          registeredDeviceLabel: targetStaff.registeredDeviceLabel || null,
          deviceBoundAt: targetStaff.deviceBoundAt || null,
        },
        summary,
        days,
        config: {
          isConfigured:
            school?.attendanceSettings?.latitude != null &&
            school?.attendanceSettings?.longitude != null,
          radiusMeters: school?.attendanceSettings?.radiusMeters ?? 50,
          locationName: school?.attendanceSettings?.locationName || '',
          enforceSingleDevice: school?.attendanceSettings?.enforceSingleDevice !== false,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// 5. Admin / Permitted: Set Holiday or Working Sunday Override for a Date
export const setCalendarDayOverride = async (req, res, next) => {
  try {
    if (!canManageAttendance(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to manage holidays or Sunday overrides.',
      });
    }

    const schoolId = getSchoolId(req);
    const { date, dayType, title } = req.body;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
      return res.status(400).json({ success: false, message: 'Valid date (YYYY-MM-DD) is required.' });
    }

    if (dayType === 'NORMAL') {
      await AttendanceCalendarDay.deleteOne({ school: schoolId, date });
      return res.status(200).json({
        success: true,
        message: `Calendar override removed for ${date}. Default schedule restored.`,
      });
    }

    if (!['HOLIDAY', 'WORKING_SUNDAY'].includes(dayType)) {
      return res.status(400).json({
        success: false,
        message: 'dayType must be HOLIDAY, WORKING_SUNDAY, or NORMAL.',
      });
    }

    if (dayType === 'WORKING_SUNDAY' && !isSundayDate(date)) {
      return res.status(400).json({
        success: false,
        message: 'WORKING_SUNDAY can only be applied to a Sunday date.',
      });
    }

    const doc = await AttendanceCalendarDay.findOneAndUpdate(
      { school: schoolId, date },
      {
        school: schoolId,
        date,
        month: date.slice(0, 7),
        dayType,
        title: (title || (dayType === 'HOLIDAY' ? 'School Holiday' : 'Working Sunday')).trim(),
        createdBy: req.user._id,
      },
      { upsert: true, new: true }
    );

    res.status(200).json({
      success: true,
      message:
        dayType === 'HOLIDAY'
          ? `${date} marked as Holiday.`
          : `${date} enabled as Working Sunday.`,
      data: doc,
    });
  } catch (error) {
    next(error);
  }
};

// 6. Admin / Permitted: Get Daily Staff Attendance Register for a Date
export const getDailyStaffAttendance = async (req, res, next) => {
  try {
    if (!canManageAttendance(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view all staff attendance.',
      });
    }

    const schoolId = getSchoolId(req);
    const today = getTodayIST();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : today;
    const sunday = isSundayDate(date);

    const [staffList, records, override] = await Promise.all([
      Staff.find({ school: schoolId, status: 'ACTIVE' })
        .sort({ name: 1 })
        .select('name employeeCode designation department phone email registeredDeviceId registeredDeviceLabel deviceBoundAt')
        .lean(),
      StaffAttendance.find({ school: schoolId, date }).lean(),
      AttendanceCalendarDay.findOne({ school: schoolId, date }).lean(),
    ]);

    const recordMap = new Map(records.map((r) => [r.staff.toString(), r]));

    let dayStatus = 'WORKING_DAY';
    if (override?.dayType === 'HOLIDAY') dayStatus = 'HOLIDAY';
    else if (sunday && override?.dayType !== 'WORKING_SUNDAY') dayStatus = 'SUNDAY_OFF';
    else if (sunday && override?.dayType === 'WORKING_SUNDAY') dayStatus = 'WORKING_SUNDAY';

    let presentCount = 0;
    let absentCount = 0;
    let halfDayCount = 0;
    let leaveCount = 0;

    const rows = staffList.map((s) => {
      const rec = recordMap.get(s._id.toString()) || null;
      const status = rec ? rec.status : 'ABSENT';
      if (dayStatus === 'WORKING_DAY' || dayStatus === 'WORKING_SUNDAY') {
        if (status === 'PRESENT') presentCount += 1;
        else if (status === 'HALF_DAY') halfDayCount += 1;
        else if (status === 'LEAVE') leaveCount += 1;
        else absentCount += 1;
      }
      return {
        id: s._id.toString(),
        name: s.name,
        employeeCode: s.employeeCode,
        designation: s.designation,
        phone: s.phone,
        hasRegisteredDevice: Boolean(s.registeredDeviceId),
        registeredDeviceLabel: s.registeredDeviceLabel || null,
        status,
        attendance: rec
          ? {
              status: rec.status,
              checkInTime: rec.checkInTime,
              distanceMeters: rec.distanceMeters,
              markType: rec.markType,
              remarks: rec.remarks,
            }
          : null,
      };
    });

    res.status(200).json({
      success: true,
      data: {
        date,
        isSunday: sunday,
        dayStatus,
        overrideTitle: override?.title || '',
        summary: {
          totalStaff: staffList.length,
          present: presentCount,
          absent: absentCount,
          halfDay: halfDayCount,
          leave: leaveCount,
        },
        staff: rows,
      },
    });
  } catch (error) {
    next(error);
  }
};

// 7. Admin / Permitted: Mark or Update Any Staff Attendance Manually
export const adminMarkStaffAttendance = async (req, res, next) => {
  try {
    if (!canManageAttendance(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to update staff attendance.',
      });
    }

    const schoolId = getSchoolId(req);
    const { staffId, date, status, remarks } = req.body;

    if (!staffId || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
      return res.status(400).json({ success: false, message: 'staffId and valid date are required.' });
    }

    if (!['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid attendance status.' });
    }

    const staff = await Staff.findOne({ _id: staffId, school: schoolId }).select('_id name').lean();
    if (!staff) {
      return res.status(404).json({ success: false, message: 'Staff member not found.' });
    }

    const record = await StaffAttendance.findOneAndUpdate(
      { school: schoolId, staff: staff._id, date },
      {
        school: schoolId,
        staff: staff._id,
        date,
        month: date.slice(0, 7),
        status,
        checkInTime: new Date(),
        markedBy: req.user._id,
        markType: 'ADMIN_OVERRIDE',
        remarks: (remarks || '').trim(),
      },
      { upsert: true, new: true }
    );

    res.status(200).json({
      success: true,
      message: `${staff.name} marked ${status} for ${date}.`,
      data: record,
    });
  } catch (error) {
    next(error);
  }
};

// 8. Admin / Permitted: Reset Registered Device for a Staff Member
export const resetStaffDevice = async (req, res, next) => {
  try {
    if (!canManageAttendance(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to reset staff devices.',
      });
    }

    const schoolId = getSchoolId(req);
    const { staffId } = req.params;

    const updated = await Staff.findOneAndUpdate(
      { _id: staffId, school: schoolId },
      {
        registeredDeviceId: null,
        registeredDeviceLabel: null,
        deviceBoundAt: null,
      },
      { new: true }
    ).select('name');

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Staff member not found.' });
    }

    res.status(200).json({
      success: true,
      message: `Phone binding cleared for ${updated.name}. They can now mark attendance from a new phone.`,
    });
  } catch (error) {
    next(error);
  }
};
