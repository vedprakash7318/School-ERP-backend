import jwt from 'jsonwebtoken';
import { User, SchoolSubscription } from '../models/index.js';

export const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'super_secret_school_erp_jwt_key_2026_!@#');

    const userDoc = await User.findById(decoded.id)
      .select('-password')
      .populate('school', 'name slug code status admissionPrefix chargeAdmissionFeeOnPromotion')
      .lean();

    if (!userDoc) {
      return res.status(401).json({ success: false, message: 'User not found or token invalid.' });
    }

    if (userDoc.status === 'BLOCKED') {
      return res.status(403).json({ success: false, message: 'Your account has been blocked. Please contact Super Admin.' });
    }

    const user = {
      ...userDoc,
      id: userDoc._id.toString(),
      schoolId: userDoc.school?._id
        ? userDoc.school._id.toString()
        : userDoc.school
        ? userDoc.school.toString()
        : null,
    };

    // If user belongs to a school, check school status and active subscription
    if (user.school) {
      if (user.school.status === 'BLOCKED') {
        return res.status(403).json({ success: false, message: 'Your school account is blocked. Contact support.' });
      }
      if (user.school._id) {
        user.school.id = user.school._id.toString();
      }

      const latestSub = await SchoolSubscription.findOne({
        school: user.school._id || user.school,
      })
        .sort({ createdAt: -1 })
        .populate('plan', 'name billingCycle durationDays price')
        .lean();

      const isExpired = latestSub
        ? latestSub.status === 'EXPIRED' || new Date(latestSub.endDate) < new Date()
        : true;
      req.subscription = latestSub
        ? {
            ...latestSub,
            id: latestSub._id.toString(),
            isExpired,
            status: isExpired ? 'EXPIRED' : latestSub.status,
          }
        : null;
      req.isSubscriptionExpired = isExpired;
    }

    req.user = user;
    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
  }
};

export const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Forbidden: Requires role [${roles.join(', ')}]`,
      });
    }
    next();
  };
};

export const checkActiveSubscription = (req, res, next) => {
  if (req.user?.role === 'SUPER_ADMIN') {
    return next();
  }

  // Allow all read-only inspection methods (GET, HEAD, OPTIONS)
  // This allows the school admin to view everything (students, ledger, classes, staff, receipts, etc.) even after subscription expiration!
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }

  // Allow admin password change if needed
  if (req.path === '/settings/password') {
    return next();
  }

  // For any write/mutation operation (POST, PUT, PATCH, DELETE):
  if (req.isSubscriptionExpired) {
    return res.status(402).json({
      success: false,
      isReadOnly: true,
      message:
        'Subscription Expired: School ERP is in Read-Only mode. All records can be viewed, but adding, editing, or deleting data is disabled until license renewal.',
    });
  }
  next();
};
