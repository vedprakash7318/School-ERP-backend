import bcrypt from 'bcryptjs';
import {
  Staff,
  StaffApplication,
  User,
  Department,
  Designation,
  SubjectAssignment,
  ClassRoom,
} from '../models/index.js';
import { getSchoolId } from '../utils/schoolHelper.js';

// Helper: Ensure any active Principal User in this school has a linked Staff entry with designation 'Principal'
const ensurePrincipalInStaff = async (schoolId) => {
  const principals = await User.find({
    school: schoolId,
    role: 'PRINCIPAL',
    status: { $ne: 'BLOCKED' },
  }).lean();

  for (const p of principals) {
    const cleanEmail = (p.email || '').toLowerCase().trim();
    const existing = cleanEmail
      ? await Staff.findOne({ school: schoolId, email: cleanEmail }).lean()
      : null;

    if (!existing) {
      await Staff.create({
        school: schoolId,
        employeeCode: 'PRINCIPAL',
        name: p.name,
        email: cleanEmail || undefined,
        phone: p.phone?.trim() || 'N/A',
        designation: 'Principal',
        department: 'Administration',
        joiningDate: p.createdAt || new Date(),
        status: p.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
      }).catch(() => {});
    }
  }
};

// 1. Get Approved Staff list with server-side pagination, search & status filter
export const getStaffList = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const search = req.query.search ? req.query.search.trim() : '';
    const status = req.query.status || '';

    const skip = (page - 1) * limit;

    const principalUsers = await User.find({
      school: schoolId,
      role: 'PRINCIPAL',
      status: { $ne: 'BLOCKED' },
    })
      .select('name email phone status createdAt')
      .lean();

    // Ensure Principal exists in Staff collection only if missing (non-blocking check on single query)
    for (const p of principalUsers) {
      const cleanEmail = (p.email || '').toLowerCase().trim();
      const exists = cleanEmail
        ? await Staff.exists({ school: schoolId, email: cleanEmail })
        : false;
      if (!exists) {
        await Staff.create({
          school: schoolId,
          employeeCode: 'PRINCIPAL',
          name: p.name,
          email: cleanEmail || undefined,
          phone: p.phone?.trim() || 'N/A',
          designation: 'Principal',
          department: 'Administration',
          joiningDate: p.createdAt || new Date(),
          status: p.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
        }).catch(() => {});
      }
    }

    const principalEmails = new Set(
      principalUsers.map((p) => (p.email || '').toLowerCase().trim()).filter(Boolean)
    );
    const requesterEmail = (req.user?.email || '').toLowerCase().trim();

    const query = { school: schoolId };
    if (status) query.status = status;

    // When a Principal is logged in, hide Principal/self entries from the Staff directory
    if (req.user?.role === 'PRINCIPAL') {
      const excludedEmails = new Set(principalEmails);
      if (requesterEmail) excludedEmails.add(requesterEmail);
      query.employeeCode = { $ne: 'PRINCIPAL' };
      query.designation = { $not: /^principal$/i };
      if (excludedEmails.size > 0) {
        query.email = { $nin: Array.from(excludedEmails) };
      }
    }

    if (search) {
      const regex = new RegExp(search, 'i');
      query.$or = [
        { name: regex },
        { employeeCode: regex },
        { email: regex },
        { phone: regex },
        { designation: regex },
        { department: regex },
      ];
    }

    const [total, staffDocs] = await Promise.all([
      Staff.countDocuments(query),
      Staff.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const staffIds = staffDocs.map((s) => s._id);
    const [allAssignments, allClassesTaught] = await Promise.all([
      SubjectAssignment.find({ staff: { $in: staffIds } })
        .populate('classRoom', 'name section')
        .populate('subject', 'name code')
        .lean(),
      ClassRoom.find({ classTeacher: { $in: staffIds } })
        .select('name section classTeacher')
        .lean(),
    ]);

    const assignmentsByStaff = {};
    allAssignments.forEach((a) => {
      const sid = a.staff ? a.staff.toString() : '';
      if (!assignmentsByStaff[sid]) assignmentsByStaff[sid] = [];
      assignmentsByStaff[sid].push({ ...a, id: a._id.toString() });
    });

    const classesByStaff = {};
    allClassesTaught.forEach((c) => {
      const sid = c.classTeacher ? c.classTeacher.toString() : '';
      if (!classesByStaff[sid]) classesByStaff[sid] = [];
      classesByStaff[sid].push({ ...c, id: c._id.toString() });
    });

    const staff = staffDocs.map((member) => {
      const memberEmail = (member.email || '').toLowerCase().trim();
      const isPrincipal =
        member.employeeCode === 'PRINCIPAL' ||
        (member.designation || '').toLowerCase().trim() === 'principal' ||
        (memberEmail && principalEmails.has(memberEmail));
      const isSelf = Boolean(requesterEmail && memberEmail && memberEmail === requesterEmail);

      return {
        ...member,
        id: member._id.toString(),
        isPrincipal,
        isSelf,
        assignments: assignmentsByStaff[member._id.toString()] || [],
        classesTaught: classesByStaff[member._id.toString()] || [],
      };
    });

    res.status(200).json({
      success: true,
      data: staff,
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

// 2. Create Staff Directly (Auto-enables Teacher/Staff Login by Email with Phone Number as Password)
export const createStaff = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const {
      name,
      email,
      phone,
      designation,
      department,
      qualification,
      joiningDate,
      status,
      salary,
      photo,
      aadharNo,
      panNo,
      bankName,
      accountNo,
      ifscCode,
      pfUan,
      employeeCode,
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Full Name is required.' });
    }
    if (!phone || !phone.trim()) {
      return res.status(400).json({ success: false, message: 'Phone Number is required.' });
    }
    if (!email || !email.trim()) {
      return res.status(400).json({ success: false, message: 'Email Address is required for teacher/staff login.' });
    }

    const finalDesignation = (designation || '').trim() || 'Teacher';
    const finalDepartment = (department || '').trim();

    const cleanEmail = email.toLowerCase().trim();
    const cleanPhone = phone.trim();

    // Auto-generate employeeCode if not provided: EMP-YYYY-XXXX
    let code = employeeCode ? employeeCode.trim() : null;
    if (!code) {
      const year = new Date().getFullYear();
      const count = await Staff.countDocuments({ school: schoolId });
      code = `EMP-${year}-${String(count + 1).padStart(3, '0')}`;
    }

    const staffMember = await Staff.create({
      school: schoolId,
      employeeCode: code,
      name: name.trim(),
      email: cleanEmail,
      phone: cleanPhone,
      designation: finalDesignation,
      department: finalDepartment,
      qualification: qualification ? qualification.trim() : '',
      joiningDate: joiningDate ? new Date(joiningDate) : new Date(),
      status: status || 'ACTIVE',
      salary: salary ? parseFloat(salary) : 0,
      photo: photo || null,
      aadharNo: aadharNo || '',
      panNo: panNo || '',
      bankName: bankName || '',
      accountNo: accountNo || '',
      ifscCode: ifscCode || '',
      pfUan: pfUan || '',
    });

    // Automatically create or update User Account for Login (Auto-password = Phone number)
    let userAccount = await User.findOne({ email: cleanEmail });
    if (!userAccount) {
      const hashedPassword = await bcrypt.hash(cleanPhone, 10);
      userAccount = await User.create({
        name: name.trim(),
        email: cleanEmail,
        password: hashedPassword,
        phone: cleanPhone,
        role: 'STAFF',
        status: status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
        school: schoolId,
        permissions: {
          students: 'NONE',
          attendance: 'NONE',
          classes: 'NONE',
          subjects: 'NONE',
          fees: 'NONE',
          staff: 'NONE',
          sessions: 'NONE',
          settings: 'NONE',
        },
      });
    }

    res.status(201).json({
      success: true,
      message: `Staff member created successfully! Login enabled with Email: ${cleanEmail} and Password: ${cleanPhone}`,
      data: staffMember,
      userCreated: Boolean(userAccount),
    });
  } catch (error) {
    next(error);
  }
};

// 3. Update Staff Details (Syncs with User Login Account)
export const updateStaff = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;
    const updateData = { ...req.body };

    if (updateData.email) updateData.email = updateData.email.toLowerCase().trim();
    if (updateData.salary !== undefined) updateData.salary = parseFloat(updateData.salary);
    if (updateData.joiningDate) updateData.joiningDate = new Date(updateData.joiningDate);

    const updated = await Staff.findOneAndUpdate(
      { _id: id, school: schoolId },
      updateData,
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Staff member not found' });
    }

    // Sync with User Login Account if exists
    if (updated.email) {
      const existingUser = await User.findOne({ email: updated.email });
      if (existingUser) {
        existingUser.name = updated.name;
        if (updated.phone) existingUser.phone = updated.phone;
        if (updated.status) existingUser.status = updated.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';
        await existingUser.save();
      } else {
        const hashedPassword = await bcrypt.hash(updated.phone || 'school123', 10);
        await User.create({
          name: updated.name,
          email: updated.email,
          password: hashedPassword,
          phone: updated.phone || '',
          role: 'STAFF',
          status: updated.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
          school: schoolId,
        });
      }
    }

    res.status(200).json({
      success: true,
      message: 'Staff member updated successfully',
      data: updated,
    });
  } catch (error) {
    next(error);
  }
};

// 4. Delete Staff Member
export const deleteStaff = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;

    const existing = await Staff.findOne({ _id: id, school: schoolId }).lean();
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Staff member not found' });
    }

    const requesterEmail = (req.user?.email || '').toLowerCase().trim();
    const targetEmail = (existing.email || '').toLowerCase().trim();
    const linkedUser = targetEmail ? await User.findOne({ email: targetEmail }).select('role').lean() : null;

    if (
      existing.employeeCode === 'PRINCIPAL' ||
      (existing.designation || '').toLowerCase().trim() === 'principal' ||
      linkedUser?.role === 'PRINCIPAL' ||
      (requesterEmail && targetEmail && requesterEmail === targetEmail)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Principal or active self account cannot be deleted from the Staff directory.',
      });
    }

    const staff = await Staff.findOneAndDelete({ _id: id, school: schoolId });

    // Clean up assignments, class teacher pointers & User login account
    await Promise.all([
      SubjectAssignment.deleteMany({ staff: id }),
      ClassRoom.updateMany({ classTeacher: id }, { classTeacher: null }),
      staff.email ? User.findOneAndDelete({ email: staff.email.toLowerCase().trim() }) : Promise.resolve(),
    ]);

    res.status(200).json({
      success: true,
      message: 'Staff member deleted successfully and all assignments cleared.',
    });
  } catch (error) {
    next(error);
  }
};

// 5. Get Staff Applications (Pending Self-Onboarding)
export const getStaffApplications = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const search = req.query.search ? req.query.search.trim() : '';
    const status = req.query.status || 'PENDING';

    const skip = (page - 1) * limit;

    const query = { school: schoolId };
    if (status) query.status = status;
    if (search) {
      const regex = new RegExp(search, 'i');
      query.$or = [
        { name: regex },
        { email: regex },
        { phone: regex },
        { subjectsTaught: regex },
      ];
    }

    const total = await StaffApplication.countDocuments(query);
    const applications = await StaffApplication.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    res.status(200).json({
      success: true,
      data: applications,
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

// 6. 1-Click Approve Staff Application -> Creates Staff Record & User Login Account
export const approveStaffApplication = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;
    const { designation, department, salary } = req.body;

    const app = await StaffApplication.findOne({ _id: id, school: schoolId, status: 'PENDING' });
    if (!app) {
      return res.status(404).json({ success: false, message: 'Pending staff application not found' });
    }

    // 1. Generate Employee Code: EMP-YYYY-XXX
    const year = new Date().getFullYear();
    const count = await Staff.countDocuments({ school: schoolId });
    const employeeCode = `EMP-${year}-${String(count + 1).padStart(3, '0')}`;

    // 2. Create Staff Record
    const staff = await Staff.create({
      school: schoolId,
      employeeCode,
      name: app.name,
      email: app.email,
      phone: app.phone,
      designation: designation || app.subjectsTaught || 'Teacher',
      department: department || 'Academics',
      qualification: app.highestQualification || '',
      joiningDate: new Date(),
      status: 'ACTIVE',
      salary: salary ? parseFloat(salary) : (app.expectedSalary || 0),
      photo: app.photo || null,
      aadharNo: app.aadharNo || '',
      panNo: app.panNo || '',
      bankName: app.bankName || '',
      accountNo: app.accountNo || '',
      ifscCode: app.ifscCode || '',
      pfUan: app.pfUan || '',
    });

    // 3. Create or update User Account for Login (Default password = phone number)
    const existingUser = await User.findOne({ email: app.email.toLowerCase().trim() });
    let createdUser = null;

    if (!existingUser) {
      const hashedPassword = await bcrypt.hash(app.phone.trim(), 10);
      createdUser = await User.create({
        name: app.name,
        email: app.email.toLowerCase().trim(),
        password: hashedPassword,
        phone: app.phone.trim(),
        role: 'STAFF',
        status: 'ACTIVE',
        school: schoolId,
      });
    }

    // 4. Update Application status to APPROVED
    app.status = 'APPROVED';
    await app.save();

    res.status(200).json({
      success: true,
      message: `Staff application approved successfully! Employee Code: ${employeeCode}. User login enabled with password: ${app.phone}`,
      data: {
        staff,
        userAccountCreated: Boolean(createdUser),
      },
    });
  } catch (error) {
    next(error);
  }
};

// 7. Reject Staff Application
export const rejectStaffApplication = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;
    const { remarks } = req.body;

    const app = await StaffApplication.findOneAndUpdate(
      { _id: id, school: schoolId },
      { status: 'REJECTED', remarks: remarks || 'Application not shortlisted.' },
      { new: true }
    );

    if (!app) {
      return res.status(404).json({ success: false, message: 'Application not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Staff application has been rejected.',
      data: app,
    });
  } catch (error) {
    next(error);
  }
};

// 8. Get Designations & Departments
export const getDesignationsAndDepartments = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);

    const [designations, departments] = await Promise.all([
      Designation.find({ school: schoolId }).sort({ name: 1 }),
      Department.find({ school: schoolId }).sort({ name: 1 }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        designations,
        departments,
      },
    });
  } catch (error) {
    next(error);
  }
};

// 9. Create Designation
export const createDesignation = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { name } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Designation name is required' });
    }

    const designation = await Designation.findOneAndUpdate(
      { school: schoolId, name: name.trim() },
      { name: name.trim() },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    res.status(201).json({ success: true, message: 'Designation created', data: designation });
  } catch (error) {
    next(error);
  }
};

// 10. Create Department
export const createDepartment = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { name } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Department name is required' });
    }

    const department = await Department.findOneAndUpdate(
      { school: schoolId, name: name.trim() },
      { name: name.trim() },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    res.status(201).json({ success: true, message: 'Department created', data: department });
  } catch (error) {
    next(error);
  }
};

// 11. Get single Staff member by ID (includes Class Teacher, Subject Assignments & Login Info)
export const getStaffById = async (req, res, next) => {
  try {
    const schoolId = getSchoolId(req);
    const { id } = req.params;

    const staff = await Staff.findOne({ _id: id, school: schoolId }).lean();

    if (!staff) {
      return res.status(404).json({ success: false, message: 'Staff member not found' });
    }

    const [classTeacherOf, subjectAssignments, userAccount] = await Promise.all([
      ClassRoom.find({ school: schoolId, classTeacher: staff._id })
        .select('name section roomNo')
        .lean(),
      SubjectAssignment.find({ school: schoolId, staff: staff._id })
        .populate('classRoom', 'name section')
        .populate('subject', 'name code type')
        .lean(),
      staff.email
        ? User.findOne({ school: schoolId, email: staff.email.toLowerCase().trim() })
            .select('name email role status phone')
            .lean()
        : Promise.resolve(null),
    ]);

    res.status(200).json({
      success: true,
      data: {
        ...staff,
        id: staff._id.toString(),
        classTeacherOf: classTeacherOf.map((c) => ({
          id: c._id.toString(),
          name: c.name,
          section: c.section,
          roomNo: c.roomNo || '',
        })),
        assignedSubjects: subjectAssignments.map((a) => ({
          id: a._id.toString(),
          classRoom: a.classRoom
            ? { id: a.classRoom._id.toString(), name: a.classRoom.name, section: a.classRoom.section }
            : null,
          subject: a.subject
            ? { id: a.subject._id.toString(), name: a.subject.name, code: a.subject.code || '', type: a.subject.type || 'CORE' }
            : null,
        })),
        loginAccount: userAccount
          ? {
              id: userAccount._id.toString(),
              email: userAccount.email,
              role: userAccount.role,
              status: userAccount.status,
            }
          : null,
      },
    });
  } catch (error) {
    next(error);
  }
};

// 12. Admin / Allowed Person: Update Teacher / Staff Login Password
export const updateStaffPassword = async (req, res, next) => {
  try {
    const canManageStaff =
      ['SUPER_ADMIN', 'SCHOOL_ADMIN'].includes(req.user?.role) ||
      (req.user?.role === 'PRINCIPAL' && req.user?.permissions?.staff !== 'NONE') ||
      req.user?.permissions?.staff === 'WRITE';

    if (!canManageStaff) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Only School Admin or authorized person can update staff passwords.',
      });
    }

    const schoolId = getSchoolId(req);
    const { id } = req.params;
    const { newPassword } = req.body;

    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long.',
      });
    }

    const staff = await Staff.findOne({ _id: id, school: schoolId });
    if (!staff) {
      return res.status(404).json({ success: false, message: 'Staff member not found' });
    }

    if (!staff.email) {
      return res.status(400).json({
        success: false,
        message: 'This staff member does not have an email address configured for login.',
      });
    }

    const cleanEmail = staff.email.toLowerCase().trim();
    const hashedPassword = await bcrypt.hash(String(newPassword), 10);

    let userAccount = await User.findOne({ email: cleanEmail });
    if (userAccount) {
      if (userAccount.school && userAccount.school.toString() !== schoolId.toString()) {
        return res.status(403).json({
          success: false,
          message: 'This email belongs to another school account.',
        });
      }
      userAccount.password = hashedPassword;
      userAccount.status = staff.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';
      await userAccount.save();
    } else {
      userAccount = await User.create({
        name: staff.name,
        email: cleanEmail,
        password: hashedPassword,
        phone: staff.phone || '',
        role: 'STAFF',
        status: staff.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
        school: schoolId,
      });
    }

    res.status(200).json({
      success: true,
      message: `Login password updated successfully for ${staff.name} (${cleanEmail}).`,
    });
  } catch (error) {
    next(error);
  }
};
