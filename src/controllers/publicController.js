import bcrypt from 'bcryptjs';
import {
  School,
  AcademicSession,
  ClassRoom,
  Student,
  StaffApplication,
  SchoolSubscription,
  SubscriptionPlan,
  User,
  Enquiry,
} from '../models/index.js';

// Get public school branding & config by slug (for :slug/login, :slug/admission, :slug/join-staff)
export const getPublicSchoolBySlug = async (req, res, next) => {
  try {
    const { slug } = req.params;

    const school = await School.findOne({ slug: slug.toLowerCase().trim() }).lean();

    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found with this URL' });
    }

    if (school.status === 'SUSPENDED' || school.status === 'BLOCKED') {
      return res.status(403).json({
        success: false,
        message: 'This school portal is currently suspended. Please contact administration.',
      });
    }

    const [activeSession, classes] = await Promise.all([
      AcademicSession.findOne({ school: school._id, isActive: true })
        .select('name isActive')
        .lean(),
      ClassRoom.find({ school: school._id })
        .select('name section')
        .sort({ name: 1, section: 1 })
        .lean(),
    ]);

    const publicData = {
      id: school._id.toString(),
      name: school.name,
      slug: school.slug,
      code: school.code,
      admissionPrefix: school.admissionPrefix,
      logo: school.logo,
      email: school.email,
      phone: school.phone,
      address: school.address,
      city: school.city,
      state: school.state,
      status: school.status,
      sessions: activeSession ? [{ ...activeSession, id: activeSession._id.toString() }] : [],
      classes: classes.map((c) => ({ ...c, id: c._id.toString() })),
    };

    res.status(200).json({ success: true, data: publicData });
  } catch (error) {
    next(error);
  }
};

// Public Online Student Admission Form Submission (/:slug/admission)
export const submitPublicAdmission = async (req, res, next) => {
  try {
    const { slug } = req.params;
    const {
      firstName,
      lastName,
      classId,
      gender,
      dob,
      bloodGroup,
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
    } = req.body;

    const school = await School.findOne({ slug: slug.toLowerCase().trim() });
    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found' });
    }

    // Check school active subscription
    const activeSub = await SchoolSubscription.findOne({
      school: school._id,
      status: 'ACTIVE',
    }).sort({ endDate: -1 });

    const isExpired = activeSub ? new Date(activeSub.endDate) < new Date() : true;
    if (isExpired) {
      return res.status(403).json({
        success: false,
        message: 'Online admissions are currently paused for this institution. Please contact school administration.',
      });
    }

    if (!firstName || !lastName || !classId || !parentName || !parentPhone) {
      return res.status(400).json({
        success: false,
        message: 'First Name, Last Name, Class, Parent Name, and Parent Phone are required.',
      });
    }

    const activeSession = await AcademicSession.findOne({ school: school._id, isActive: true });

    // Generate Temporary Admission No: [PREFIX]-PENDING-[YEAR]-[COUNT]
    const year = new Date().getFullYear();
    const count = await Student.countDocuments({ school: school._id });
    const tempAdmissionNo = `${school.admissionPrefix || 'DPS'}-APP-${year}-${String(count + 1).padStart(4, '0')}`;
    const tempRollNo = `P-${String(count + 1).padStart(3, '0')}`;

    const newStudent = await Student.create({
      school: school._id,
      classRoom: classId,
      academicSession: activeSession ? activeSession._id : null,
      admissionNo: tempAdmissionNo,
      rollNo: tempRollNo,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      gender: gender || 'MALE',
      dob: dob ? new Date(dob) : null,
      bloodGroup: bloodGroup || '',
      category: category || 'GENERAL',
      nationality: nationality || 'Indian',
      photo: photo || null,
      parentName: parentName.trim(),
      fatherOccupation: fatherOccupation || '',
      motherName: motherName || '',
      motherOccupation: motherOccupation || '',
      parentPhone: parentPhone.trim(),
      secondaryPhone: secondaryPhone || '',
      email: email ? email.toLowerCase().trim() : '',
      address: address || '',
      previousSchool: previousSchool || '',
      previousBoard: previousBoard || '',
      previousMarks: previousMarks || '',
      hasTC: Boolean(hasTC),
      healthNotes: healthNotes || '',
      documentsChecked: typeof documentsChecked === 'object' ? JSON.stringify(documentsChecked) : documentsChecked || '[]',
      declarationAccepted: declarationAccepted !== undefined ? Boolean(declarationAccepted) : true,
      status: 'PENDING',
    });

    res.status(201).json({
      success: true,
      message: 'Admission application submitted successfully! Your application is under review by the school administration.',
      data: {
        applicationNo: tempAdmissionNo,
        studentName: `${newStudent.firstName} ${newStudent.lastName}`,
        status: newStudent.status,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Public Online Staff Self-Onboarding Form Submission (/:slug/join-staff)
export const submitPublicStaffApplication = async (req, res, next) => {
  try {
    const { slug } = req.params;
    const {
      name,
      email,
      phone,
      gender,
      dob,
      maritalStatus,
      fatherHusbandName,
      address,
      aadharNo,
      panNo,
      bankName,
      accountNo,
      ifscCode,
      pfUan,
      highestQualification,
      subjectsTaught,
      experienceYears,
      employmentType,
      expectedSalary,
      photo,
    } = req.body;

    const school = await School.findOne({ slug: slug.toLowerCase().trim() });
    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found' });
    }

    // Check school active subscription
    const activeSub = await SchoolSubscription.findOne({
      school: school._id,
      status: 'ACTIVE',
    }).sort({ endDate: -1 });

    const isExpired = activeSub ? new Date(activeSub.endDate) < new Date() : true;
    if (isExpired) {
      return res.status(403).json({
        success: false,
        message: 'Online admissions are currently paused for this institution. Please contact school administration.',
      });
    }

    if (!name || !email || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Full Name, Email address, and Phone number are required.',
      });
    }

    // Check if an application with this email already exists
    const existing = await StaffApplication.findOne({
      school: school._id,
      email: email.toLowerCase().trim(),
    });

    if (existing) {
      return res.status(400).json({
        success: false,
        message: 'An application with this email address has already been submitted for this school.',
      });
    }

    const application = await StaffApplication.create({
      school: school._id,
      name: name.trim(),
      email: email.toLowerCase().trim(),
      phone: phone.trim(),
      gender: gender || 'MALE',
      dob: dob ? new Date(dob) : null,
      maritalStatus: maritalStatus || 'SINGLE',
      fatherHusbandName: fatherHusbandName || '',
      address: address || '',
      aadharNo: aadharNo || '',
      panNo: panNo || '',
      bankName: bankName || '',
      accountNo: accountNo || '',
      ifscCode: ifscCode || '',
      pfUan: pfUan || '',
      highestQualification: highestQualification || '',
      subjectsTaught: subjectsTaught || '',
      experienceYears: experienceYears || '0',
      employmentType: employmentType || 'FULL_TIME',
      expectedSalary: expectedSalary ? parseFloat(expectedSalary) : 0,
      photo: photo || null,
      status: 'PENDING',
    });

    res.status(201).json({
      success: true,
      message: 'Staff application submitted successfully! The school principal/admin will review your credentials.',
      data: {
        applicationId: application._id,
        name: application.name,
        email: application.email,
        status: application.status,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Sales Website: Get active subscription plans
export const getPublicPlans = async (req, res, next) => {
  try {
    const plans = await SubscriptionPlan.find({ isActive: true })
      .sort({ price: 1, durationDays: 1 })
      .lean();
    res.status(200).json({
      success: true,
      data: plans.map((p) => ({ ...p, id: p._id.toString() })),
    });
  } catch (error) {
    next(error);
  }
};

// Sales Website: Dynamic Landing Data (Live Plans + Trial Offer + Platform Stats)
export const getPublicLandingData = async (req, res, next) => {
  try {
    const [plans, activeSchools, totalStudents, totalStaff] = await Promise.all([
      SubscriptionPlan.find({ isActive: true }).sort({ price: 1, durationDays: 1 }).lean(),
      School.countDocuments({ status: 'ACTIVE' }),
      Student.countDocuments({ status: 'ACTIVE' }),
      User.countDocuments({ role: { $in: ['TEACHER', 'STAFF', 'PRINCIPAL'] }, status: 'ACTIVE' }),
    ]);

    const formattedPlans = plans.map((p) => ({ ...p, id: p._id.toString() }));
    const trialPlan =
      formattedPlans.find((p) => Number(p.price) === 0 || /trial/i.test(p.name)) || {
        id: 'default-trial',
        name: '7-Day Free Trial',
        billingCycle: 'WEEKLY',
        price: 0,
        durationDays: 7,
        description: 'Full ERP access with your own school portal URL, student admission, fee ledger & GPS attendance.',
        maxStudents: 500,
        maxStaff: 50,
        isFreeTrial: true,
      };

    const paidPlans = formattedPlans.filter((p) => Number(p.price) > 0);

    res.status(200).json({
      success: true,
      data: {
        trialPlan: {
          ...trialPlan,
          durationDays: Number(trialPlan.durationDays) || 7,
          price: 0,
        },
        plans: paidPlans,
        allPlans: formattedPlans,
        stats: {
          activeSchools,
          totalStudents,
          totalStaff,
        },
        support: {
          hours: '9:00 AM – 7:00 PM Everyday',
          phones: ['9569403372', '9793833451'],
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// Sales Website: Submit an Enquiry / Callback Lead
export const submitPublicEnquiry = async (req, res, next) => {
  try {
    const { schoolName, contactName, phone, email, city, studentCount, message, source } = req.body;

    if (!contactName?.trim() || !phone?.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Contact Name and Mobile Number are required.',
      });
    }

    const enquiry = await Enquiry.create({
      schoolName: (schoolName || 'School Enquiry').trim(),
      contactName: contactName.trim(),
      phone: phone.trim(),
      email: (email || '').toLowerCase().trim(),
      city: (city || '').trim(),
      studentCount: (studentCount || '').trim(),
      message: (message || '').trim(),
      source: source || 'WEBSITE',
      status: 'NEW',
    });

    res.status(201).json({
      success: true,
      message: 'Enquiry submitted successfully! Our team will contact you shortly.',
      data: enquiry,
    });
  } catch (error) {
    next(error);
  }
};

// Sales Website: Self-Serve Free Trial Registration (Instant School + Admin + 7-Day Trial Plan)
export const registerTrialSchool = async (req, res, next) => {
  try {
    const { schoolName, ownerName, email, phone, password, city, state } = req.body;

    if (!schoolName?.trim() || !ownerName?.trim() || !email?.trim() || !phone?.trim()) {
      return res.status(400).json({
        success: false,
        message: 'School Name, Owner Name, Email, and Mobile Number are required.',
      });
    }

    const cleanEmail = email.toLowerCase().trim();
    const cleanPhone = phone.trim();
    const cleanSchoolName = schoolName.trim();

    const [existingUser, existingSchoolEmail] = await Promise.all([
      User.findOne({ email: cleanEmail }),
      School.findOne({ email: cleanEmail }),
    ]);

    if (existingUser || existingSchoolEmail) {
      return res.status(400).json({
        success: false,
        message: 'An account or school with this email already exists. Please sign in or use another email.',
      });
    }

    // Generate unique slug
    let baseSlug = cleanSchoolName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'school';
    let cleanSlug = baseSlug;
    let slugCounter = 1;
    while (await School.exists({ slug: cleanSlug })) {
      cleanSlug = `${baseSlug}-${slugCounter}`;
      slugCounter += 1;
    }

    // Generate unique school code & admission prefix
    const initials = cleanSchoolName.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4) || 'SCH';
    let schoolCode = `${initials}${Math.floor(1000 + Math.random() * 9000)}`;
    while (await School.exists({ code: schoolCode })) {
      schoolCode = `${initials}${Math.floor(1000 + Math.random() * 9000)}`;
    }
    const admissionPrefix = cleanSchoolName.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 3) || 'SCH';

    const rawPassword = password && password.trim().length >= 4 ? password.trim() : cleanPhone;
    const hashedPassword = await bcrypt.hash(rawPassword, 10);

    // 1. Find or create Free Trial Plan (7 Days)
    let trialPlan =
      (await SubscriptionPlan.findOne({
        $or: [{ name: /free\s*trial/i }, { price: 0, isActive: true }],
      })) ||
      (await SubscriptionPlan.create({
        name: '7-Day Free Trial',
        billingCycle: 'WEEKLY',
        price: 0,
        durationDays: 7,
        description: 'Complimentary 7-day full-feature trial for new schools.',
        maxStudents: 500,
        maxStaff: 50,
        isActive: true,
      }));

    // 2. Create School
    const school = await School.create({
      name: cleanSchoolName,
      slug: cleanSlug,
      code: schoolCode,
      admissionPrefix,
      email: cleanEmail,
      phone: cleanPhone,
      city: (city || '').trim(),
      state: (state || '').trim(),
      status: 'ACTIVE',
    });

    // 3. Create School Admin (Owner)
    const ownerUser = await User.create({
      name: ownerName.trim(),
      email: cleanEmail,
      password: hashedPassword,
      phone: cleanPhone,
      role: 'SCHOOL_ADMIN',
      status: 'ACTIVE',
      school: school._id,
    });

    // 4. Create Active Academic Session
    const currentYear = new Date().getFullYear();
    await AcademicSession.create({
      school: school._id,
      name: `${currentYear}-${currentYear + 1}`,
      startDate: new Date(`${currentYear}-04-01`),
      endDate: new Date(`${currentYear + 1}-03-31`),
      isActive: true,
    });

    // 5. Assign Active Free Trial Subscription
    const startDate = new Date();
    const endDate = new Date();
    endDate.setDate(startDate.getDate() + (trialPlan.durationDays || 7));

    const subscription = await SchoolSubscription.create({
      school: school._id,
      plan: trialPlan._id,
      startDate,
      endDate,
      status: 'ACTIVE',
      paymentStatus: 'PAID',
      amountPaid: 0,
      notes: 'Self-registered 7-Day Free Trial via Sales Website',
    });

    // 6. Log Enquiry / Trial Lead for Super Admin follow-up
    await Enquiry.create({
      schoolName: cleanSchoolName,
      contactName: ownerName.trim(),
      phone: cleanPhone,
      email: cleanEmail,
      city: (city || '').trim(),
      message: `Instant ${trialPlan.durationDays}-Day Free Trial activated (${cleanSlug})`,
      source: 'TRIAL_SIGNUP',
      status: 'TRIAL_STARTED',
      school: school._id,
    });

    res.status(201).json({
      success: true,
      message: `Free ${trialPlan.durationDays}-Day Trial activated for ${cleanSchoolName}!`,
      data: {
        school: {
          id: school._id.toString(),
          name: school.name,
          slug: school.slug,
          code: school.code,
          admissionPrefix: school.admissionPrefix,
        },
        credentials: {
          email: ownerUser.email,
          password: rawPassword,
          role: ownerUser.role,
        },
        subscription: {
          planName: trialPlan.name,
          durationDays: trialPlan.durationDays,
          startDate,
          endDate,
        },
        links: {
          loginPath: `/${school.slug}/login`,
          admissionPath: `/${school.slug}/admission`,
          joinStaffPath: `/${school.slug}/join-staff`,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};
