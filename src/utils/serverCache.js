const cacheStore = new Map();
const MAX_CACHE_ENTRIES = 1200;

export const getCacheValue = (key) => {
  const entry = cacheStore.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cacheStore.delete(key);
    return null;
  }
  return entry.value;
};

export const setCacheValue = (key, value, ttlMs = 45000) => {
  if (cacheStore.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cacheStore.keys().next().value;
    if (oldestKey) cacheStore.delete(oldestKey);
  }
  cacheStore.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
};

export const invalidateByPrefix = (prefix) => {
  if (!prefix) return;
  for (const key of cacheStore.keys()) {
    if (key.startsWith(prefix)) {
      cacheStore.delete(key);
    }
  }
};

export const invalidateSchoolCache = (schoolId) => {
  if (!schoolId) {
    invalidateAllCache();
    return;
  }
  const sid = String(schoolId);
  invalidateByPrefix(`auth:school:${sid}:`);
  invalidateByPrefix(`resp:school:${sid}:`);
  invalidateByPrefix('resp:public:');
  invalidateByPrefix('resp:super:');
};

export const invalidateUserCache = (userId) => {
  if (!userId) return;
  const uid = String(userId);
  for (const key of cacheStore.keys()) {
    if (key.includes(`:user:${uid}`) || key === `auth:user:${uid}`) {
      cacheStore.delete(key);
    }
  }
};

export const invalidateAllCache = () => {
  cacheStore.clear();
};

const normalizeCachePath = (originalUrl = '') => {
  try {
    const [pathname, rawQuery] = originalUrl.split('?');
    if (!rawQuery) return pathname;
    const params = new URLSearchParams(rawQuery);
    params.delete('_t');
    params.delete('fresh');
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  } catch {
    return originalUrl;
  }
};

const buildResponseCacheKey = (req) => {
  const normPath = normalizeCachePath(req.originalUrl || req.url);
  if (!req.user) {
    return `resp:public:${normPath}`;
  }
  if (req.user.role === 'SUPER_ADMIN') {
    return `resp:super:${req.user.id}:${normPath}`;
  }
  const sid = req.user.schoolId || 'noschool';
  const role = req.user.role || 'USER';
  const scopeSegment = ['STAFF', 'TEACHER', 'PRINCIPAL'].includes(role)
    ? `${role}:${req.user.id}`
    : 'ADMIN';
  return `resp:school:${sid}:${scopeSegment}:${normPath}`;
};

/**
 * Per-tenant read-through RAM response cache with instant invalidation on any
 * successful write (POST/PUT/PATCH/DELETE). Cuts repeat reads from seconds to ~1ms.
 */
export const responseCacheMiddleware = ({ ttlMs = 45000 } = {}) => (req, res, next) => {
  const method = (req.method || 'GET').toUpperCase();

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 400) {
        if (req.baseUrl?.startsWith('/api/super-admin')) {
          invalidateAllCache();
        } else if (req.user?.schoolId) {
          invalidateSchoolCache(req.user.schoolId);
        } else {
          invalidateAllCache();
        }
      }
    });
    return next();
  }

  if (method !== 'GET') {
    return next();
  }

  if (req.query?.fresh === '1') {
    return next();
  }

  const key = buildResponseCacheKey(req);
  const cached = getCacheValue(key);
  if (cached !== null) {
    res.setHeader('X-Cache', 'HIT');
    return res.status(200).json(cached);
  }

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 200 && res.statusCode < 300 && body && body.success !== false) {
      setCacheValue(key, body, ttlMs);
    }
    res.setHeader('X-Cache', 'MISS');
    return originalJson(body);
  };

  return next();
};
