import jwt from 'jsonwebtoken';
import { User, SchoolSubscription } from '../models/index.js';
import { getCacheValue, setCacheValue } from '../utils/serverCache.js';

const AUTH_CACHE_TTL_MS = 30000;

export const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'super_secret_school_erp_jwt_key_2026_!@#');

    const authSchoolHint = decoded.schoolId ? String(decoded.schoolId) : '';
    const cacheKey = authSchoolHint
      ? `auth:school:${authSchoolHint}:user:${decoded.id}`
      : `auth:user:${decoded.id}`;

    const cachedAuth = getCacheValue(cacheKey);
    if (cachedAuth) {
      if (cachedAuth.user.status === 'BLOCKED') {
        return res.status(403).json({ success: false, message: 'Your account has been blocked. Please contact Super Admin.' });
      }
      if (cachedAuth.user.school?.status === 'BLOCKED') {
        return res.status(403).json({ success: false, message: 'Your school account is blocked. Contact support.' });
      }

      if (cachedAuth.subscription) {
        const sub = cachedAuth.subscription;
        const isExpired = sub.status === 'EXPIRED' || new Date(sub.endDate) < new Date();
        req.subscription = {
          ...sub,
          isExpired,
          status: isExpired ? 'EXPIRED' : sub.status,
        };
        req.isSubscriptionExpired = isExpired;
      } else {
        req.subscription = null;
        req.isSubscriptionExpired = Boolean(cachedAuth.user.school);
      }

      req.user = cachedAuth.user;
      return next();
    }

    const userPromise = User.findById(decoded.id)
      .select('-password')
      .populate('school', 'name slug code email phone logo status admissionPrefix chargeAdmissionFeeOnPromotion')
      .lean();

    const subPromise = authSchoolHint
      ? SchoolSubscription.findOne({ school: authSchoolHint })
          .sort({ createdAt: -1 })
          .populate('plan', 'name billingCycle durationDays price')
          .lean()
      : Promise.resolve(null);

    const [userDoc, preloadedSub] = await Promise.all([userPromise, subPromise]);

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

    let normalizedSub = null;
    let isExpired = false;

    // If user belongs to a school, check school status and active subscription
    if (user.school) {
      if (user.school.status === 'BLOCKED') {
        return res.status(403).json({ success: false, message: 'Your school account is blocked. Contact support.' });
      }
      if (user.school._id) {
        user.school.id = user.school._id.toString();
      }

      const resolvedSchoolId = (user.school._id || user.school).toString();
      const latestSub =
        preloadedSub && resolvedSchoolId === authSchoolHint
          ? preloadedSub
          : await SchoolSubscription.findOne({ school: resolvedSchoolId })
              .sort({ createdAt: -1 })
              .populate('plan', 'name billingCycle durationDays price')
              .lean();

      isExpired = latestSub
        ? latestSub.status === 'EXPIRED' || new Date(latestSub.endDate) < new Date()
        : true;
      normalizedSub = latestSub
        ? {
            ...latestSub,
            id: latestSub._id.toString(),
            isExpired,
            status: isExpired ? 'EXPIRED' : latestSub.status,
          }
        : null;
      req.subscription = normalizedSub;
      req.isSubscriptionExpired = isExpired;
    }

    const finalCacheKey = user.schoolId
      ? `auth:school:${user.schoolId}:user:${decoded.id}`
      : `auth:user:${decoded.id}`;
    setCacheValue(finalCacheKey, { user, subscription: normalizedSub }, AUTH_CACHE_TTL_MS);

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
