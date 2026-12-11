import bcrypt from 'bcryptjs';
import {
  School,
  User,
  AcademicSession,
  SubscriptionPlan,
  SchoolSubscription,
  Student,
  Staff,
  ClassRoom,
  Enquiry,
  PlatformConfig,
} from '../models/index.js';

// Super Admin: List all schools with server-side pagination, search & status filter
export const getAllSchools = async (req, res, next) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const search = req.query.search ? req.query.search.trim() : '';
    const status = req.query.status || '';

    const skip = (page - 1) * limit;

    const query = {};
    if (status) {
      if (status === 'EXPIRED') {
        const expiredSubSchoolIds = await SchoolSubscription.distinct('school', {
          $or: [{ status: 'EXPIRED' }, { endDate: { $lt: new Date() } }],
        });
        query._id = { $in: expiredSubSchoolIds };
      } else {
        query.status = status;
      }
    }
    if (search) {
      const regex = new RegExp(search, 'i');
      query.$or = [
        { name: regex },
        { slug: regex },
        { code: regex },
        { email: regex },
        { phone: regex },
        { city: regex },
      ];
    }

    const [total, schools] = await Promise.all([
      School.countDocuments(query),
      School.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const schoolIds = schools.map((s) => s._id);
    const [usersDocs, subDocs, activeSessionDocs, studentAgg, staffAgg, classAgg] = schoolIds.length
      ? await Promise.all([
          User.find({
            school: { $in: schoolIds },
            role: { $in: ['PRINCIPAL', 'SCHOOL_ADMIN'] },
          })
            .select('id school name email phone status role')
            .lean(),
          SchoolSubscription.find({ school: { $in: schoolIds } })
            .sort({ createdAt: -1 })
            .populate('plan')
            .lean(),
          AcademicSession.find({ school: { $in: schoolIds }, isActive: true }).lean(),
          Student.aggregate([
            { $match: { school: { $in: schoolIds } } },
            { $group: { _id: '$school', count: { $sum: 1 } } },
          ]),
          Staff.aggregate([
            { $match: { school: { $in: schoolIds } } },
            { $group: { _id: '$school', count: { $sum: 1 } } },
          ]),
          ClassRoom.aggregate([
            { $match: { school: { $in: schoolIds } } },
            { $group: { _id: '$school', count: { $sum: 1 } } },
          ]),
        ])
      : [[], [], [], [], [], []];

    const usersBySchool = new Map();
    for (const u of usersDocs) {
      const sid = u.school ? u.school.toString() : '';
      if (!usersBySchool.has(sid)) usersBySchool.set(sid, []);
      usersBySchool.get(sid).push({ ...u, id: u._id.toString() });
    }
    const latestSubBySchool = new Map();
    for (const sub of subDocs) {
      const sid = sub.school ? sub.school.toString() : '';
      if (!latestSubBySchool.has(sid)) latestSubBySchool.set(sid, sub);
    }
    const sessionBySchool = new Map(
      activeSessionDocs.map((s) => [s.school.toString(), { ...s, id: s._id.toString() }])
    );
    const stuCountMap = new Map(studentAgg.map((r) => [r._id.toString(), r.count]));
    const staffCountMap = new Map(staffAgg.map((r) => [r._id.toString(), r.count]));
    const classCountMap = new Map(classAgg.map((r) => [r._id.toString(), r.count]));

    const now = new Date();
    const schoolsWithDetails = schools.map((school) => {
      const sid = school._id.toString();
      const subscription = latestSubBySchool.get(sid) || null;

      let subObj = null;
      let isSubscriptionActive = false;
      let subscriptionStatus = 'NO_PLAN';

      if (subscription) {
        const isExpired = new Date(subscription.endDate) < now;
        isSubscriptionActive = !isExpired && subscription.status !== 'CANCELLED';
        subscriptionStatus = isExpired ? 'EXPIRED' : subscription.status;
        subObj = {
          ...subscription,
          id: subscription._id.toString(),
          isExpired,
          status: subscriptionStatus,
        };
        if (isExpired && subscription.status === 'ACTIVE') {
          SchoolSubscription.updateOne({ _id: subscription._id }, { status: 'EXPIRED' }).exec();
        }
      }

      const activeSession = sessionBySchool.get(sid);

      return {
        ...school,
        id: sid,
        users: usersBySchool.get(sid) || [],
        subscriptions: subObj ? [subObj] : [],
        isSubscriptionActive,
        subscriptionStatus,
        sessions: activeSession ? [activeSession] : [],
        _count: {
          students: stuCountMap.get(sid) || 0,
          staffMembers: staffCountMap.get(sid) || 0,
          classes: classCountMap.get(sid) || 0,
        },
      };
    });

    res.status(200).json({
      success: true,
      data: schoolsWithDetails,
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

// Super Admin: Create a new School, Auto-generate School Owner Account & optional Principal Account
export const createSchool = async (req, res, next) => {
  try {
    const {
      name,
      slug,
      code,
      admissionPrefix,
      email,
      phone,
      logo,
      address,
      city,
      state,
      ownerName,
      ownerEmail,
      ownerPhone,
      ownerPassword,
      adminName,
      adminEmail,
      adminPassword,
      principalName,
      principalEmail,
      principalPhone,
      planId,
    } = req.body;

    if (!name || !slug || !email || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Name, Slug, Email, and Phone number are required.',
      });
    }

    const cleanSlug = slug.toLowerCase().trim().replace(/[^a-z0-9-]/g, '-');

    // Auto-generate school code if not provided (School Code is Optional)
    let schoolCode = code && code.trim() ? code.toUpperCase().trim() : null;
    if (!schoolCode) {
      const initials = name.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4) || 'SCH';
      const randSuffix = Math.floor(1000 + Math.random() * 9000);
      schoolCode = `${initials}${randSuffix}`;
    }

    // Check code, slug or email uniqueness
    const uniquenessConditions = [
      { slug: cleanSlug },
      { email: email.toLowerCase().trim() },
    ];
    if (schoolCode) {
      uniquenessConditions.push({ code: schoolCode });
    }

    const existingSchool = await School.findOne({ $or: uniquenessConditions });
    if (existingSchool) {
      return res.status(400).json({
        success: false,
        message: 'A school with this slug, code, or official email already exists.',
      });
    }

    // Determine School Owner credentials
    const finalOwnerEmail = (ownerEmail || adminEmail || email).toLowerCase().trim();
    const existingOwner = await User.findOne({ email: finalOwnerEmail });
    if (existingOwner) {
      return res.status(400).json({
        success: false,
        message: 'A user account with this email already exists.',
      });
    }

    const finalOwnerName = ownerName || adminName || `${name} Owner`;
    const finalOwnerPhone = (ownerPhone || phone).trim();
    const initialOwnerPassword = (ownerPassword && ownerPassword.trim()) || (adminPassword && adminPassword.trim()) || finalOwnerPhone;
    const hashedOwnerPassword = await bcrypt.hash(initialOwnerPassword, 10);

    // Fetch plan details if planId provided
    let plan = null;
    if (planId) {
      plan = await SubscriptionPlan.findById(planId);
    }

    // 1. Create School
    const newSchool = await School.create({
      name: name.trim(),
      slug: cleanSlug,
      code: schoolCode,
      admissionPrefix: admissionPrefix ? admissionPrefix.toUpperCase().trim() : 'DPS',
      email: email.toLowerCase().trim(),
      phone: phone.trim(),
      logo: logo || null,
      address: address || '',
      city: city || '',
      state: state || '',
      status: 'ACTIVE',
    });

    // 2. Create School Owner Account (Role: SCHOOL_ADMIN)
    const ownerUser = await User.create({
      name: finalOwnerName,
      email: finalOwnerEmail,
      password: hashedOwnerPassword,
      phone: finalOwnerPhone,
      role: 'SCHOOL_ADMIN', // School Owner / Director / Management
      status: 'ACTIVE',
      school: newSchool._id,
    });

    // 3. Optional: Create Principal Account if specified separately
    let principalUser = null;
    if (principalEmail && principalEmail.toLowerCase().trim() !== finalOwnerEmail) {
      const princEmailClean = principalEmail.toLowerCase().trim();
      const existingPrinc = await User.findOne({ email: princEmailClean });
      if (!existingPrinc) {
        const princPhone = (principalPhone || phone).trim();
        const hashedPrincPassword = await bcrypt.hash(princPhone, 10);
        principalUser = await User.create({
          name: principalName || `${name} Principal`,
          email: princEmailClean,
          password: hashedPrincPassword,
          phone: princPhone,
          role: 'PRINCIPAL', // Principal & Academic Head
          status: 'ACTIVE',
          school: newSchool._id,
        });
      }
    }

    // 4. Create Default Active Academic Session (e.g. 2025-2026)
    const currentYear = new Date().getFullYear();
    await AcademicSession.create({
      school: newSchool._id,
      name: `${currentYear}-${currentYear + 1}`,
      startDate: new Date(`${currentYear}-04-01`),
      endDate: new Date(`${currentYear + 1}-03-31`),
      isActive: true,
    });

    // 5. Assign subscription if plan specified
    let subscription = null;
    if (plan) {
      const startDate = new Date();
      const endDate = new Date();
      endDate.setDate(startDate.getDate() + (plan.durationDays || 30));

      subscription = await SchoolSubscription.create({
        school: newSchool._id,
        plan: plan._id,
        startDate,
        endDate,
        status: 'ACTIVE',
        paymentStatus: 'PAID',
        amountPaid: plan.price,
        notes: `Initial ${plan.billingCycle} subscription upon creation`,
      });
    }

    res.status(201).json({
      success: true,
      message: `School created successfully! School Owner password is set to: ${initialOwnerPassword}`,
      data: {
        school: newSchool,
        ownerUser: {
          id: ownerUser.id || ownerUser._id,
          name: ownerUser.name,
          email: ownerUser.email,
          phone: ownerUser.phone,
          role: ownerUser.role,
        },
        principalUser: principalUser
          ? {
              id: principalUser.id || principalUser._id,
              name: principalUser.name,
              email: principalUser.email,
              phone: principalUser.phone,
              role: principalUser.role,
            }
          : null,
        initialPassword: initialOwnerPassword,
        subscription,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Super Admin: Toggle School Status (ACTIVE <-> SUSPENDED / BLOCKED)
export const toggleSchoolStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!['ACTIVE', 'SUSPENDED', 'BLOCKED', 'INACTIVE'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status value' });
    }

    const school = await School.findByIdAndUpdate(id, { status }, { new: true });
    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found' });
    }

    await User.updateMany({ school: id }, { status });

    res.status(200).json({
      success: true,
      message: `School has been marked as ${status} successfully`,
      data: school,
    });
  } catch (error) {
    next(error);
  }
};

// Super Admin: Delete School
export const deleteSchool = async (req, res, next) => {
  try {
    const { id } = req.params;

    await School.findByIdAndDelete(id);
    await Promise.all([
      User.deleteMany({ school: id }),
      AcademicSession.deleteMany({ school: id }),
      SchoolSubscription.deleteMany({ school: id }),
      Student.deleteMany({ school: id }),
      Staff.deleteMany({ school: id }),
      ClassRoom.deleteMany({ school: id }),
    ]);

    res.status(200).json({
      success: true,
      message: 'School and all associated data deleted successfully',
    });
  } catch (error) {
    next(error);
  }
};

// Super Admin: Update School Admin credentials
export const updateSchoolAdmin = async (req, res, next) => {
  try {
    const { id } = req.params; // schoolId
    const { name, email, phone, password, status } = req.body;

    const admin = await User.findOne({
      school: id,
      role: { $in: ['PRINCIPAL', 'SCHOOL_ADMIN'] },
    });

    if (!admin) {
      return res.status(404).json({ success: false, message: 'School admin not found' });
    }

    if (name) admin.name = name;
    if (email) admin.email = email.toLowerCase().trim();
    if (phone) admin.phone = phone.trim();
    if (status) admin.status = status;
    if (password && password.trim().length > 0) {
      admin.password = await bcrypt.hash(password.trim(), 10);
    }

    await admin.save();

    res.status(200).json({
      success: true,
      message: 'School admin details updated successfully',
      data: {
        id: admin.id || admin._id,
        name: admin.name,
        email: admin.email,
        phone: admin.phone,
        status: admin.status,
        role: admin.role,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Super Admin Dashboard Metrics
export const getSuperAdminDashboardStats = async (req, res, next) => {
  try {
    const [
      totalSchools,
      activeSchools,
      suspendedSchools,
      totalStudents,
      totalStaff,
      plans,
      activeSubscriptions,
      trialSignupsCount,
      enquiriesCount,
    ] = await Promise.all([
      School.countDocuments(),
      School.countDocuments({ status: 'ACTIVE' }),
      School.countDocuments({ status: { $in: ['SUSPENDED', 'BLOCKED'] } }),
      Student.countDocuments(),
      Staff.countDocuments(),
      SubscriptionPlan.countDocuments(),
      SchoolSubscription.countDocuments({
        status: 'ACTIVE',
        endDate: { $gte: new Date() },
      }),
      Enquiry.countDocuments({ source: 'TRIAL_SIGNUP' }),
      Enquiry.countDocuments({ source: 'WEBSITE' }),
    ]);

    const recentSchoolsDocs = await School.find()
      .sort({ createdAt: -1 })
      .limit(5)
      .lean();

    const recentSchools = await Promise.all(
      recentSchoolsDocs.map(async (school) => {
        const [sub, studentCount, staffCount] = await Promise.all([
          SchoolSubscription.findOne({ school: school._id })
            .sort({ createdAt: -1 })
            .populate('plan')
            .lean(),
          Student.countDocuments({ school: school._id }),
          Staff.countDocuments({ school: school._id }),
        ]);

        let subObj = null;
        let isSubscriptionActive = false;
        let subscriptionStatus = 'NO_PLAN';

        if (sub) {
          const isExpired = new Date(sub.endDate) < new Date();
          isSubscriptionActive = !isExpired && sub.status !== 'CANCELLED';
          subscriptionStatus = isExpired ? 'EXPIRED' : sub.status;
          subObj = {
            ...sub,
            id: sub._id.toString(),
            isExpired,
            status: subscriptionStatus,
          };
          if (isExpired && sub.status === 'ACTIVE') {
            SchoolSubscription.updateOne({ _id: sub._id }, { status: 'EXPIRED' }).exec();
          }
        }

        return {
          ...school,
          id: school._id.toString(),
          isSubscriptionActive,
          subscriptionStatus,
          subscriptions: subObj ? [subObj] : [],
          _count: { students: studentCount, staffMembers: staffCount },
        };
      })
    );

    res.status(200).json({
      success: true,
      data: {
        totalSchools,
        activeSchools,
        suspendedSchools,
        totalStudents,
        totalStaff,
        totalPlans: plans,
        activeSubscriptions,
        trialSignupsCount,
        enquiriesCount,
        recentSchools,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Super Admin: Get Sales Enquiries & Free Trial Leads
export const getEnquiries = async (req, res, next) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const status = req.query.status || '';
    const source = req.query.source || '';
    const skip = (page - 1) * limit;

    const query = {};
    if (status) query.status = status;
    if (source) query.source = source;

    const [total, enquiries, trialsCount, enquiriesCount, convertedCount] = await Promise.all([
      Enquiry.countDocuments(query),
      Enquiry.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('school', 'name slug code status')
        .lean(),
      Enquiry.countDocuments({ source: 'TRIAL_SIGNUP' }),
      Enquiry.countDocuments({ source: 'WEBSITE' }),
      Enquiry.countDocuments({ status: 'CONVERTED' }),
    ]);

    res.status(200).json({
      success: true,
      data: enquiries.map((e) => ({ ...e, id: e._id.toString() })),
      summary: {
        trialsCount,
        enquiriesCount,
        convertedCount,
        totalLeads: trialsCount + enquiriesCount,
      },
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

// Super Admin: Update Enquiry Lead Status / Notes
export const updateEnquiryStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status, notes } = req.body;
    const updates = {};
    if (status) updates.status = status;
    if (notes !== undefined) updates.notes = notes;

    const updated = await Enquiry.findByIdAndUpdate(id, updates, { new: true });
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Enquiry not found' });
    }
    res.status(200).json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
};

// Super Admin: Get Sales Website App Download & Redirect Settings
export const getSalesConfig = async (req, res, next) => {
  try {
    let config = await PlatformConfig.findOne({ key: 'global' }).lean();
    if (!config) {
      config = await PlatformConfig.create({
        key: 'global',
        appDownloadUrl: '',
        schoolAppUrl: '',
        allowWebRedirect: false,
      });
    }
    res.status(200).json({
      success: true,
      data: {
        appDownloadUrl: config.appDownloadUrl || '',
        schoolAppUrl: config.schoolAppUrl || '',
        allowWebRedirect: Boolean(config.allowWebRedirect),
      },
    });
  } catch (error) {
    next(error);
  }
};

// Super Admin: Update Sales Website App Download & Redirect Settings
export const updateSalesConfig = async (req, res, next) => {
  try {
    const { appDownloadUrl, schoolAppUrl, allowWebRedirect } = req.body;
    const updated = await PlatformConfig.findOneAndUpdate(
      { key: 'global' },
      {
        appDownloadUrl: (appDownloadUrl || '').trim(),
        schoolAppUrl: (schoolAppUrl || '').trim(),
        allowWebRedirect: Boolean(allowWebRedirect),
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    res.status(200).json({
      success: true,
      message: 'App Download & Redirect settings saved!',
      data: {
        appDownloadUrl: updated.appDownloadUrl || '',
        schoolAppUrl: updated.schoolAppUrl || '',
        allowWebRedirect: Boolean(updated.allowWebRedirect),
      },
    });
  } catch (error) {
    next(error);
  }
};
