import {
  School,
  Staff,
  User,
  StaffAttendance,
  AttendanceCalendarDay,
} from '../models/index.js';
import { getSchoolId } from '../utils/schoolHelper.js';

export const formatDateIST = (dateInput) => {
  if (!dateInput) return getTodayIST();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(dateInput));
};

export const getTodayIST = () => {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
};

const getCurrentMinutesIST = () => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return h * 60 + m;
};

const parseHHMMToMinutes = (hhmm, fallbackMinutes) => {
  if (!/^\d{2}:\d{2}$/.test(hhmm || '')) return fallbackMinutes;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export const isSundayDate = (dateStr) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
};

export const canManageAttendance = (user) => {
  if (!user) return false;
  if (['SUPER_ADMIN', 'SCHOOL_ADMIN'].includes(user.role)) return true;
  if (user.role === 'PRINCIPAL' && user.permissions?.attendance !== 'NONE') return true;
  return false;
};

export const canUpdateMarkedAttendance = (user) => {
  if (!user) return false;
  return ['SUPER_ADMIN', 'SCHOOL_ADMIN'].includes(user.role);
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

export const resolvePersonForAttendance = async (schoolId, user) => {
  if (!user) return null;
  const staff = await resolveStaffForUser(schoolId, user);
  if (staff) {
    return {
      kind: 'STAFF',
      staff,
      userDoc: user,
      name: staff.name,
      roleLabel: staff.designation || 'Staff',
      employeeCode: staff.employeeCode || '',
      registeredDeviceId: staff.registeredDeviceId || null,
      registeredDeviceLabel: staff.registeredDeviceLabel || null,
      deviceBoundAt: staff.deviceBoundAt || null,
      filterQuery: { school: schoolId, staff: staff._id },
    };
  }
  if (user.role === 'PRINCIPAL') {
    return {
      kind: 'PRINCIPAL',
      staff: null,
      userDoc: user,
      name: user.name,
      roleLabel: 'Principal',
      employeeCode: 'PRINCIPAL',
      registeredDeviceId: user.registeredDeviceId || null,
      registeredDeviceLabel: user.registeredDeviceLabel || null,
      deviceBoundAt: user.deviceBoundAt || null,
      filterQuery: { school: schoolId, user: user._id },
    };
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

// 1. Get Attendance Config (Dynamic Radius, Working Hours, Device Policy)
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
        schoolStartTime: settings.schoolStartTime || '09:00',
        lateAfterTime: settings.lateAfterTime || '09:15',
        halfDayAfterTime: settings.halfDayAfterTime || '11:30',
        schoolEndTime: settings.schoolEndTime || '15:00',
        isConfigured: settings.latitude !== null && settings.longitude !== null,
        canManage: canManageAttendance(req.user),
        canUpdateAttendance: canUpdateMarkedAttendance(req.user),
      },
    });
  } catch (error) {
    next(error);
  }
};

// 2. Update Attendance Config (Admin only)
export const updateAttendanceConfig = async (req, res, next) => {
  try {
    if (!['SUPER_ADMIN', 'SCHOOL_ADMIN'].includes(req.user?.role)) {
      return res.status(403).json({
        success: false,
        message: 'Only School Admin can update attendance location and working hours.',
      });
    }

    const schoolId = getSchoolId(req);
    const {
      latitude,
      longitude,
      radiusMeters,
      locationName,
      enforceSingleDevice,
      schoolStartTime,
      lateAfterTime,
      halfDayAfterTime,
      schoolEndTime,
    } = req.body;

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
          schoolStartTime: /^\d{2}:\d{2}$/.test(schoolStartTime || '') ? schoolStartTime : '09:00',
          lateAfterTime: /^\d{2}:\d{2}$/.test(lateAfterTime || '') ? lateAfterTime : '09:15',
          halfDayAfterTime: /^\d{2}:\d{2}$/.test(halfDayAfterTime || '') ? halfDayAfterTime : '11:30',
          schoolEndTime: /^\d{2}:\d{2}$/.test(schoolEndTime || '') ? schoolEndTime : '15:00',
        },
      },
      { new: true }
    ).select('attendanceSettings');

    res.status(200).json({
      success: true,
      message: `School attendance settings saved (${radius}m radius).`,
      data: {
        ...updated.attendanceSettings,
        isConfigured: true,
        canManage: true,
        canUpdateAttendance: canUpdateMarkedAttendance(req.user),
      },
    });
  } catch (error) {
    next(error);
  }
};

// Helper: Validate Single-Device Lock across both Staff and Principal Users
const verifyAndBindDevice = async (schoolId, person, deviceId, deviceLabel, today) => {
  const cleanDeviceId = (deviceId || '').trim();
  if (!cleanDeviceId) {
    return { ok: false, status: 400, message: 'Device verification token missing. Refresh and retry.' };
  }

  if (person.registeredDeviceId && person.registeredDeviceId !== cleanDeviceId) {
    return {
      ok: false,
      status: 403,
      message:
        'Your account is locked to another phone. Only 1 phone per person is allowed. Contact Admin to reset your phone.',
    };
  }

  // Check if another Staff or User in this school already owns this deviceId
  const [otherStaff, otherUser] = await Promise.all([
    Staff.findOne({
      school: schoolId,
      ...(person.staff ? { _id: { $ne: person.staff._id } } : {}),
      registeredDeviceId: cleanDeviceId,
    })
      .select('name')
      .lean(),
    User.findOne({
      school: schoolId,
      _id: { $ne: person.userDoc._id },
      registeredDeviceId: cleanDeviceId,
    })
      .select('name')
      .lean(),
  ]);

  if (otherStaff || otherUser) {
    const ownerName = otherStaff?.name || otherUser?.name;
    return {
      ok: false,
      status: 403,
      message: `This phone is already registered to ${ownerName}. Only one person can mark attendance from one phone.`,
    };
  }

  const otherToday = await StaffAttendance.findOne({
    school: schoolId,
    date: today,
    deviceId: cleanDeviceId,
    user: { $ne: person.userDoc._id },
  }).lean();

  if (otherToday) {
    return {
      ok: false,
      status: 403,
      message: 'Attendance has already been marked from this phone today for another person.',
    };
  }

  if (!person.registeredDeviceId) {
    const updatePayload = {
      registeredDeviceId: cleanDeviceId,
      registeredDeviceLabel: (deviceLabel || 'Mobile Device').slice(0, 80),
      deviceBoundAt: new Date(),
    };
    if (person.staff) {
      await Staff.updateOne({ _id: person.staff._id }, updatePayload);
    }
    await User.updateOne({ _id: person.userDoc._id }, updatePayload);
  }

  return { ok: true, cleanDeviceId };
};

// 3. Mark Own Attendance: CHECK_IN (Geo + Working Hours), CHECK_OUT (Geo), or LEAVE / ABSENT
export const markSelfAttendance = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const {
      action = 'CHECK_IN',
      latitude,
      longitude,
      deviceId,
      deviceLabel,
      remarks,
    } = req.body;

    if (!['CHECK_IN', 'CHECK_OUT', 'LEAVE', 'ABSENT'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Invalid attendance action.' });
    }

    const person = await resolvePersonForAttendance(schoolId, req.user);
    if (!person) {
      return res.status(404).json({
        success: false,
        message: 'No active staff or principal profile linked to your login.',
      });
    }
    if (person.staff && person.staff.status !== 'ACTIVE') {
      return res.status(403).json({ success: false, message: 'Your staff account is not active.' });
    }

    const today = getTodayIST();
    const month = today.slice(0, 7);

    // Holiday & Sunday validation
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

    const existing = await StaffAttendance.findOne({
      ...person.filterQuery,
      date: today,
    });

    const school = await School.findById(schoolId).select('attendanceSettings').lean();
    const settings = school?.attendanceSettings || {};
    const enforceDevice = settings.enforceSingleDevice !== false;

    // Self LEAVE or ABSENT (No GPS required, only if not already marked today)
    if (action === 'LEAVE' || action === 'ABSENT') {
      if (existing) {
        return res.status(400).json({
          success: false,
          message: `Today's attendance is already marked as ${existing.status}. Only Admin can update it.`,
        });
      }

      if (enforceDevice && deviceId) {
        const devCheck = await verifyAndBindDevice(schoolId, person, deviceId, deviceLabel, today);
        if (!devCheck.ok) {
          return res.status(devCheck.status).json({ success: false, message: devCheck.message });
        }
      }

      const record = await StaffAttendance.create({
        school: schoolId,
        staff: person.staff?._id || null,
        user: person.userDoc._id,
        personName: person.name,
        personRole: person.roleLabel,
        date: today,
        month,
        status: action,
        checkInTime: null,
        deviceId: (deviceId || '').trim() || null,
        markedBy: req.user._id,
        markType: 'SELF_LEAVE',
        remarks: (remarks || '').trim(),
      });

      return res.status(201).json({
        success: true,
        message: `Marked ${action === 'LEAVE' ? 'On Leave' : 'Absent'} for today.`,
        data: record,
      });
    }

    // Geo-Fence Check for CHECK_IN and CHECK_OUT
    if (settings.latitude == null || settings.longitude == null) {
      return res.status(400).json({
        success: false,
        message: 'School attendance location is not configured yet. Please contact School Admin.',
      });
    }

    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({
        success: false,
        message: 'GPS location is required. Please allow Location permission.',
      });
    }

    const distance = getDistanceMeters(lat, lng, settings.latitude, settings.longitude);
    const maxRadius = settings.radiusMeters || 50;

    if (distance > maxRadius) {
      return res.status(400).json({
        success: false,
        distanceMeters: Math.round(distance),
        maxRadius,
        message: `You are ${Math.round(distance)}m away from school. You must be within ${maxRadius}m.`,
      });
    }

    let boundDeviceId = null;
    if (enforceDevice) {
      const devCheck = await verifyAndBindDevice(schoolId, person, deviceId, deviceLabel, today);
      if (!devCheck.ok) {
        return res.status(devCheck.status).json({ success: false, message: devCheck.message });
      }
      boundDeviceId = devCheck.cleanDeviceId;
    }

    // CHECK_OUT
    if (action === 'CHECK_OUT') {
      if (!existing) {
        return res.status(400).json({
          success: false,
          message: 'You have not checked in today yet.',
        });
      }
      if (!['PRESENT', 'HALF_DAY'].includes(existing.status)) {
        return res.status(400).json({
          success: false,
          message: `Cannot check out because today's status is ${existing.status}.`,
        });
      }
      if (existing.checkOutTime) {
        return res.status(400).json({
          success: false,
          message: 'You have already checked out for today.',
        });
      }

      const now = new Date();
      const workingMinutes = existing.checkInTime
        ? Math.max(0, Math.round((now.getTime() - new Date(existing.checkInTime).getTime()) / 60000))
        : 0;

      existing.checkOutTime = now;
      existing.checkOutLatitude = lat;
      existing.checkOutLongitude = lng;
      existing.checkOutDistanceMeters = Math.round(distance);
      existing.workingMinutes = workingMinutes;
      await existing.save();

      return res.status(200).json({
        success: true,
        message: `Checked out successfully (${Math.round(distance)}m from school).`,
        data: existing,
      });
    }

    // CHECK_IN
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Today's attendance is already marked as ${existing.status}. Only Admin can update it.`,
      });
    }

    // Determine Present vs Late vs Half-Day from Working Hours
    const nowMinutes = getCurrentMinutesIST();
    const lateMinsThreshold = parseHHMMToMinutes(settings.lateAfterTime || '09:15', 9 * 60 + 15);
    const halfDayThreshold = parseHHMMToMinutes(settings.halfDayAfterTime || '11:30', 11 * 60 + 30);

    let computedStatus = 'PRESENT';
    let isLate = false;
    let lateMinutes = 0;

    if (nowMinutes > halfDayThreshold) {
      computedStatus = 'HALF_DAY';
      isLate = true;
      lateMinutes = nowMinutes - lateMinsThreshold;
    } else if (nowMinutes > lateMinsThreshold) {
      computedStatus = 'PRESENT';
      isLate = true;
      lateMinutes = nowMinutes - lateMinsThreshold;
    }

    const record = await StaffAttendance.create({
      school: schoolId,
      staff: person.staff?._id || null,
      user: person.userDoc._id,
      personName: person.name,
      personRole: person.roleLabel,
      date: today,
      month,
      status: computedStatus,
      checkInTime: new Date(),
      isLate,
      lateMinutes,
      latitude: lat,
      longitude: lng,
      distanceMeters: Math.round(distance),
      deviceId: boundDeviceId,
      markedBy: req.user._id,
      markType: 'SELF_GEO',
      remarks: (remarks || '').trim(),
    });

    res.status(201).json({
      success: true,
      message:
        computedStatus === 'HALF_DAY'
          ? `Checked In (Half Day due to arrival time) • ${Math.round(distance)}m from school.`
          : isLate
          ? `Checked In (Present • ${lateMinutes}m late) • ${Math.round(distance)}m from school.`
          : `Checked In Present • ${Math.round(distance)}m from school.`,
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

// 4. Get Monthly Calendar for a Staff/Principal (or Self)
export const getMonthlyAttendanceCalendar = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const today = getTodayIST();
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '')
      ? req.query.month
      : today.slice(0, 7);

    const canManage = canManageAttendance(req.user);
    let targetQuery = null;
    let targetInfo = null;
    let startDateStr = today;

    if (req.query.personKey && canManage) {
      const [kind, id] = req.query.personKey.split(':');
      if (kind === 'user') {
        const u = await User.findOne({ _id: id, school: schoolId }).lean();
        if (u) {
          startDateStr = formatDateIST(u.createdAt);
          targetQuery = { school: schoolId, user: u._id };
          targetInfo = {
            id: `user:${u._id}`,
            name: u.name,
            designation: u.role === 'PRINCIPAL' ? 'Principal' : u.role,
            employeeCode: 'PRINCIPAL',
            joinedDate: startDateStr,
          };
        }
      } else {
        const s = await Staff.findOne({ _id: id, school: schoolId }).lean();
        if (s) {
          startDateStr = formatDateIST(s.joiningDate || s.createdAt);
          targetQuery = { school: schoolId, staff: s._id };
          targetInfo = {
            id: `staff:${s._id}`,
            name: s.name,
            designation: s.designation,
            employeeCode: s.employeeCode,
            joinedDate: startDateStr,
          };
        }
      }
    } else if (req.query.staffId && canManage) {
      const s = await Staff.findOne({ _id: req.query.staffId, school: schoolId }).lean();
      if (s) {
        startDateStr = formatDateIST(s.joiningDate || s.createdAt);
        targetQuery = { school: schoolId, staff: s._id };
        targetInfo = {
          id: `staff:${s._id}`,
          name: s.name,
          designation: s.designation,
          employeeCode: s.employeeCode,
          joinedDate: startDateStr,
        };
      }
    } else {
      const person = await resolvePersonForAttendance(schoolId, req.user);
      if (person) {
        startDateStr = formatDateIST(
          person.staff ? (person.staff.joiningDate || person.staff.createdAt) : person.userDoc.createdAt
        );
        targetQuery = person.filterQuery;
        targetInfo = {
          id: person.staff ? `staff:${person.staff._id}` : `user:${person.userDoc._id}`,
          name: person.name,
          designation: person.roleLabel,
          employeeCode: person.employeeCode,
          joinedDate: startDateStr,
        };
      }
    }

    if (!targetQuery) {
      return res.status(404).json({ success: false, message: 'Staff or Principal profile not found.' });
    }

    const [attendanceRecords, overrides, school] = await Promise.all([
      StaffAttendance.find({ ...targetQuery, month }).lean(),
      AttendanceCalendarDay.find({ school: schoolId, month }).lean(),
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
      const isBeforeJoining = dateStr < startDateStr;

      let effectiveStatus = 'ABSENT';
      if (isBeforeJoining && !record) {
        effectiveStatus = 'NOT_JOINED';
      } else if (override?.dayType === 'HOLIDAY') {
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
              checkOutTime: record.checkOutTime,
              workingMinutes: record.workingMinutes || 0,
              isLate: record.isLate || false,
              lateMinutes: record.lateMinutes || 0,
              distanceMeters: record.distanceMeters,
              markType: record.markType,
              remarks: record.remarks,
              editHistory: record.editHistory || [],
            }
          : null,
      });
    }

    res.status(200).json({
      success: true,
      data: {
        month,
        today,
        staff: targetInfo,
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

// 6. Admin / Permitted: Get Daily Staff & Principal Attendance Register
export const getDailyStaffAttendance = async (req, res, next) => {
  try {
    if (!canManageAttendance(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view staff attendance.',
      });
    }

    const schoolId = getSchoolId(req);
    const today = getTodayIST();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : today;
    const sunday = isSundayDate(date);

    const [staffList, principalUsers, records, override] = await Promise.all([
      Staff.find({ school: schoolId, status: 'ACTIVE' })
        .sort({ name: 1 })
        .select('name employeeCode designation department phone email joiningDate createdAt registeredDeviceId registeredDeviceLabel')
        .lean(),
      User.find({ school: schoolId, role: 'PRINCIPAL', status: 'ACTIVE' })
        .select('name email phone role createdAt registeredDeviceId registeredDeviceLabel')
        .lean(),
      StaffAttendance.find({ school: schoolId, date }).lean(),
      AttendanceCalendarDay.findOne({ school: schoolId, date }).lean(),
    ]);

    const recordByStaff = new Map();
    const recordByUser = new Map();
    for (const r of records) {
      if (r.staff) recordByStaff.set(r.staff.toString(), r);
      if (r.user) recordByUser.set(r.user.toString(), r);
    }

    let dayStatus = 'WORKING_DAY';
    if (override?.dayType === 'HOLIDAY') dayStatus = 'HOLIDAY';
    else if (sunday && override?.dayType !== 'WORKING_SUNDAY') dayStatus = 'SUNDAY_OFF';
    else if (sunday && override?.dayType === 'WORKING_SUNDAY') dayStatus = 'WORKING_SUNDAY';

    const staffEmails = new Set(staffList.map((s) => (s.email || '').toLowerCase().trim()).filter(Boolean));
    const combinedPeople = [
      ...principalUsers
        .filter((p) => !staffEmails.has((p.email || '').toLowerCase().trim()))
        .map((p) => ({
          kind: 'PRINCIPAL',
          personKey: `user:${p._id}`,
          id: p._id.toString(),
          name: p.name,
          employeeCode: 'PRINCIPAL',
          designation: 'Principal',
          phone: p.phone || '',
          joinedDate: formatDateIST(p.createdAt),
          hasRegisteredDevice: Boolean(p.registeredDeviceId),
          registeredDeviceLabel: p.registeredDeviceLabel || null,
          rec: recordByUser.get(p._id.toString()) || null,
        })),
      ...staffList.map((s) => ({
        kind: 'STAFF',
        personKey: `staff:${s._id}`,
        id: s._id.toString(),
        name: s.name,
        employeeCode: s.employeeCode || '',
        designation: s.designation,
        phone: s.phone,
        joinedDate: formatDateIST(s.joiningDate || s.createdAt),
        hasRegisteredDevice: Boolean(s.registeredDeviceId),
        registeredDeviceLabel: s.registeredDeviceLabel || null,
        rec: recordByStaff.get(s._id.toString()) || null,
      })),
    ];

    let presentCount = 0;
    let absentCount = 0;
    let halfDayCount = 0;
    let leaveCount = 0;

    const rows = combinedPeople.map((p) => {
      const rec = p.rec;
      const isBeforeJoining = date < p.joinedDate;
      const status = rec ? rec.status : isBeforeJoining ? 'NOT_JOINED' : 'NOT_MARKED';
      if ((dayStatus === 'WORKING_DAY' || dayStatus === 'WORKING_SUNDAY') && !isBeforeJoining) {
        if (status === 'PRESENT') presentCount += 1;
        else if (status === 'HALF_DAY') halfDayCount += 1;
        else if (status === 'LEAVE') leaveCount += 1;
        else absentCount += 1;
      }
      return {
        kind: p.kind,
        personKey: p.personKey,
        id: p.id,
        name: p.name,
        employeeCode: p.employeeCode,
        designation: p.designation,
        phone: p.phone,
        joinedDate: p.joinedDate,
        hasRegisteredDevice: p.hasRegisteredDevice,
        registeredDeviceLabel: p.registeredDeviceLabel,
        status,
        attendance: rec
          ? {
              id: rec._id.toString(),
              status: rec.status,
              checkInTime: rec.checkInTime,
              checkOutTime: rec.checkOutTime,
              workingMinutes: rec.workingMinutes || 0,
              isLate: rec.isLate || false,
              lateMinutes: rec.lateMinutes || 0,
              distanceMeters: rec.distanceMeters,
              markType: rec.markType,
              remarks: rec.remarks,
              editHistory: rec.editHistory || [],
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
        canUpdateAttendance: canUpdateMarkedAttendance(req.user),
        canCheckOutAll:
          ['SUPER_ADMIN', 'SCHOOL_ADMIN'].includes(req.user?.role) ||
          (req.user?.role === 'PRINCIPAL' && req.user?.permissions?.attendance === 'WRITE'),
        summary: {
          totalStaff: rows.length,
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

// 7. Admin / Allowed Person ONLY (NOT Principal): Update Marked Attendance + Record Audit History
export const adminMarkStaffAttendance = async (req, res, next) => {
  try {
    if (!canUpdateMarkedAttendance(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only School Admin or authorized person can update attendance. Principal cannot modify attendance.',
      });
    }

    const schoolId = getSchoolId(req);
    const { personKey, staffId, date, status, remarks } = req.body;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
      return res.status(400).json({ success: false, message: 'Valid date (YYYY-MM-DD) is required.' });
    }
    if (!['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid attendance status.' });
    }

    let filter = null;
    let staffObj = null;
    let userObj = null;
    let personName = '';
    let personRole = '';

    const key = personKey || (staffId ? `staff:${staffId}` : '');
    const [kind, targetId] = key.split(':');

    if (kind === 'user') {
      userObj = await User.findOne({ _id: targetId, school: schoolId }).select('_id name role').lean();
      if (!userObj) return res.status(404).json({ success: false, message: 'User not found.' });
      filter = { school: schoolId, user: userObj._id, date };
      personName = userObj.name;
      personRole = userObj.role === 'PRINCIPAL' ? 'Principal' : userObj.role;
    } else {
      staffObj = await Staff.findOne({ _id: targetId, school: schoolId }).select('_id name designation email').lean();
      if (!staffObj) return res.status(404).json({ success: false, message: 'Staff member not found.' });
      if (staffObj.email) {
        userObj = await User.findOne({ school: schoolId, email: staffObj.email.toLowerCase().trim() })
          .select('_id')
          .lean();
      }
      filter = { school: schoolId, staff: staffObj._id, date };
      personName = staffObj.name;
      personRole = staffObj.designation || 'Staff';
    }

    const existing = await StaffAttendance.findOne(filter);
    const historyEntry = {
      previousStatus: existing ? existing.status : 'NOT_MARKED',
      newStatus: status,
      updatedBy: req.user._id,
      updatedByName: req.user.name,
      updatedByRole: req.user.role,
      reason: (remarks || '').trim(),
      updatedAt: new Date(),
    };

    let record;
    if (existing) {
      existing.status = status;
      existing.markedBy = req.user._id;
      existing.markType = 'ADMIN_OVERRIDE';
      if (remarks !== undefined) existing.remarks = (remarks || '').trim();
      existing.editHistory.unshift(historyEntry);
      record = await existing.save();
    } else {
      record = await StaffAttendance.create({
        school: schoolId,
        staff: staffObj?._id || null,
        user: userObj?._id || null,
        personName,
        personRole,
        date,
        month: date.slice(0, 7),
        status,
        checkInTime: status === 'PRESENT' || status === 'HALF_DAY' ? new Date() : null,
        markedBy: req.user._id,
        markType: 'ADMIN_OVERRIDE',
        remarks: (remarks || '').trim(),
        editHistory: [historyEntry],
      });
    }

    res.status(200).json({
      success: true,
      message: `${personName} attendance updated to ${status} for ${date}.`,
      data: record,
    });
  } catch (error) {
    next(error);
  }
};

// 8. Admin / Allowed Person: Reset Registered Device
export const resetStaffDevice = async (req, res, next) => {
  try {
    if (!canUpdateMarkedAttendance(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only School Admin or authorized person can reset registered phones.',
      });
    }

    const schoolId = getSchoolId(req);
    const rawKey = req.params.staffId;
    const [kind, targetId] = rawKey.includes(':') ? rawKey.split(':') : ['staff', rawKey];

    if (kind === 'user') {
      const updated = await User.findOneAndUpdate(
        { _id: targetId, school: schoolId },
        { registeredDeviceId: null, registeredDeviceLabel: null, deviceBoundAt: null },
        { new: true }
      ).select('name');
      if (!updated) return res.status(404).json({ success: false, message: 'User not found.' });
      return res.status(200).json({
        success: true,
        message: `Phone binding cleared for ${updated.name}.`,
      });
    }

    const updated = await Staff.findOneAndUpdate(
      { _id: targetId, school: schoolId },
      { registeredDeviceId: null, registeredDeviceLabel: null, deviceBoundAt: null },
      { new: true }
    ).select('name email');

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Staff member not found.' });
    }
    if (updated.email) {
      await User.updateOne(
        { school: schoolId, email: updated.email.toLowerCase().trim() },
        { registeredDeviceId: null, registeredDeviceLabel: null, deviceBoundAt: null }
      );
    }

    res.status(200).json({
      success: true,
      message: `Phone binding cleared for ${updated.name}.`,
    });
  } catch (error) {
    next(error);
  }
};

// 9. Admin / Permitted Principal (attendance === 'WRITE'): One-Click Check-Out All Present Staff
export const checkOutAllStaff = async (req, res, next) => {
  try {
    const allowed =
      ['SUPER_ADMIN', 'SCHOOL_ADMIN'].includes(req.user?.role) ||
      (req.user?.role === 'PRINCIPAL' && req.user?.permissions?.attendance === 'WRITE');

    if (!allowed) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Only School Admin or authorized Principal can perform Check-Out All.',
      });
    }

    const schoolId = getSchoolId(req);
    const today = getTodayIST();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.date || '') ? req.body.date : today;

    const pendingRecords = await StaffAttendance.find({
      school: schoolId,
      date,
      status: { $in: ['PRESENT', 'HALF_DAY'] },
      checkOutTime: null,
    });

    if (pendingRecords.length === 0) {
      return res.status(200).json({
        success: true,
        count: 0,
        message: 'All checked-in staff have already checked out.',
      });
    }

    const now = new Date();
    await Promise.all(
      pendingRecords.map((rec) => {
        rec.checkOutTime = now;
        rec.workingMinutes = rec.checkInTime
          ? Math.max(0, Math.round((now.getTime() - new Date(rec.checkInTime).getTime()) / 60000))
          : 0;
        rec.editHistory.unshift({
          previousStatus: rec.status,
          newStatus: rec.status,
          updatedBy: req.user._id,
          updatedByName: req.user.name,
          updatedByRole: req.user.role,
          reason: 'One-click Check-Out All',
          updatedAt: now,
        });
        return rec.save();
      })
    );

    res.status(200).json({
      success: true,
      count: pendingRecords.length,
      message: `Checked out ${pendingRecords.length} staff member(s) for ${date}.`,
    });
  } catch (error) {
    next(error);
  }
};
