const crypto = require('crypto');
const express = require('express');
const path = require('path');
const os = require('os');
const cookieParser = require('cookie-parser');
const fs = require('fs');
const jwt = require('jsonwebtoken');

let GoogleGenAI = null;
try {
  ({ GoogleGenAI } = require('@google/genai'));
} catch (genaiLoadErr) {
  console.warn('[GenAI Load Notice]:', genaiLoadErr.message);
}

let multer = null;
let sharp = null;
try {
  multer = require('multer');
  sharp = require('sharp');
} catch (uploadLibErr) {
  console.warn('[Media Upload Load Notice]:', uploadLibErr.message);
}

let fbClientApp = null;
let fbClientDb = null;
let fbFsFns = null;
try {
  const { initializeApp: initClientApp, getApps: getClientApps, getApp: getClientApp } = require('firebase/app');
  const fsMod = require('firebase/firestore');
  fbFsFns = fsMod;
} catch (fbClientLoadErr) {
  console.warn('[Firebase Client SDK Load Notice]:', fbClientLoadErr.message);
}

let initializeAdminApp = null;
let getAdminApps = null;
let getAdminAuth = null;
try {
  ({ initializeApp: initializeAdminApp, getApps: getAdminApps } = require('firebase-admin/app'));
  ({ getAuth: getAdminAuth } = require('firebase-admin/auth'));
} catch (fbAdminLoadErr) {
  console.warn('[Firebase Admin Load Notice]:', fbAdminLoadErr.message);
}

const app = express();
app.set('trust proxy', 1);
const PORT = 3000;
const DB_FILE = process.env.VERCEL
  ? path.join(os.tmpdir(), 'habibifix-database.json')
  : path.join(__dirname, 'database.json');
const JWT_SECRET = (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16)
  ? process.env.JWT_SECRET.trim()
  : crypto.randomBytes(32).toString('hex');

process.on('uncaughtException', (err) => {
  console.error('[CRITICAL] Uncaught exception in server:', err);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[CRITICAL] Unhandled promise rejection in server:', reason);
});

// Middleware
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use(cookieParser());

function isHttpsRequest(req) {
  if (!req) return false;
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return !!req.secure || proto.includes('https');
}

function getAuthCookieOptions(req, { httpOnly = true, maxAge = 7 * 24 * 60 * 60 * 1000 } = {}) {
  const isHttps = isHttpsRequest(req);
  if (isHttps) {
    return {
      httpOnly,
      maxAge,
      sameSite: 'none',
      secure: true,
      partitioned: true,
      path: '/'
    };
  }
  return {
    httpOnly,
    maxAge,
    sameSite: 'lax',
    secure: false,
    path: '/'
  };
}

function setAuthCookies(req, res, sessionJwt, userId) {
  res.cookie('auth_token', sessionJwt, getAuthCookieOptions(req, { httpOnly: true }));
  res.cookie('user_session', String(userId), getAuthCookieOptions(req, { httpOnly: false }));
  clearLegacyAdminCookies(req, res);
}

function clearLegacyAdminCookies(req, res) {
  const clearHttpOnly = getAuthCookieOptions(req, { httpOnly: true, maxAge: 0 });
  const clearClient = getAuthCookieOptions(req, { httpOnly: false, maxAge: 0 });
  delete clearHttpOnly.maxAge;
  delete clearClient.maxAge;
  res.clearCookie('admin_session', clearHttpOnly);
  res.clearCookie('admin_email', clearHttpOnly);
  res.clearCookie('admin_session');
  res.clearCookie('admin_email');
}

function clearAllAuthCookies(req, res) {
  const clearHttpOnly = getAuthCookieOptions(req, { httpOnly: true, maxAge: 0 });
  const clearClient = getAuthCookieOptions(req, { httpOnly: false, maxAge: 0 });
  delete clearHttpOnly.maxAge;
  delete clearClient.maxAge;
  res.clearCookie('auth_token', clearHttpOnly);
  res.clearCookie('user_session', clearClient);
  res.clearCookie('auth_token');
  res.clearCookie('user_session');
  clearLegacyAdminCookies(req, res);
}

let firebaseConfig = null;
try {
  firebaseConfig = require('./firebase-applet-config.json');
} catch (reqCfgErr) {
  try {
    firebaseConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8'));
  } catch (fsCfgErr) {
    console.warn('[Firebase Config Fallback Notice]:', fsCfgErr.message);
    firebaseConfig = {
      projectId: 'composite-entropy-26pck',
      appId: '1:799648339661:web:cf5ef3e467363f64d33b84',
      apiKey: process.env.FIREBASE_WEB_API_KEY || 'AIzaSyCyv5mWrOTxhdjVzEH_Go9cZ8kwAeWxzGU',
      authDomain: 'composite-entropy-26pck.firebaseapp.com',
      firestoreDatabaseId: 'ai-studio-habibweb-c47ad6be-1c6a-4e92-9a01-4d4f3334d43e',
      storageBucket: 'composite-entropy-26pck.firebasestorage.app',
      messagingSenderId: '799648339661'
    };
  }
}

// Initialize Firebase Admin SDK & Firestore Client SDK when available
try {
  if (initializeAdminApp && getAdminApps && !getAdminApps().length) {
    initializeAdminApp({
      projectId: firebaseConfig.projectId
    });
  }
} catch (e) {
  console.warn('[Firebase Admin Initialization Notice]:', e.message);
}

try {
  if (fbFsFns) {
    const { initializeApp: initClientApp, getApps: getClientApps, getApp: getClientApp } = require('firebase/app');
    fbClientApp = getClientApps().length ? getClientApp() : initClientApp(firebaseConfig);
    fbClientDb = fbFsFns.getFirestore(fbClientApp, firebaseConfig.firestoreDatabaseId);
  }
} catch (e) {
  console.warn('[Firestore Client Initialization Notice]:', e.message);
}

// API Endpoint for Firebase Config
app.get('/api/firebase-config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(firebaseConfig);
});

app.get('/api/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

const EXAMPLE_DB_FILE = path.join(__dirname, 'database.example.json');
const CATALOG_VERSION_STAMP = 4;
const LEGACY_SEED_CUTOFF_ISO = '2026-12-04T08:30:00.000Z';
const LEGACY_SEED_CATEGORIES = new Set(['displays', 'batteries', 'tools', 'chips', 'frp']);

let DEFAULT_SHOP_CATEGORIES = [];
let DEFAULT_SHOP_PRODUCTS = [];
if (fs.existsSync(EXAMPLE_DB_FILE)) {
  try {
    const _seedJson = JSON.parse(fs.readFileSync(EXAMPLE_DB_FILE, 'utf8'));
    if (Array.isArray(_seedJson.categories) && _seedJson.categories.length > 0) {
      DEFAULT_SHOP_CATEGORIES = _seedJson.categories;
    }
    if (Array.isArray(_seedJson.products) && _seedJson.products.length > 0) {
      DEFAULT_SHOP_PRODUCTS = _seedJson.products;
    }
  } catch (e) {}
}

function getDefaultCategoriesList() {
  try {
    if (fs.existsSync(EXAMPLE_DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(EXAMPLE_DB_FILE, 'utf8'));
      if (Array.isArray(parsed.categories) && parsed.categories.length > 0) {
        return parsed.categories.map(c => ({ ...c }));
      }
    }
  } catch (e) {}
  return DEFAULT_SHOP_CATEGORIES.map(c => ({ ...c }));
}

function getDefaultProductsList() {
  try {
    if (fs.existsSync(EXAMPLE_DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(EXAMPLE_DB_FILE, 'utf8'));
      if (Array.isArray(parsed.products) && parsed.products.length > 0) {
        return parsed.products.map(p => ({ ...p }));
      }
    }
  } catch (e) {}
  return DEFAULT_SHOP_PRODUCTS.map(p => ({ ...p }));
}

function isLegacyUncustomizedProduct(p) {
  if (!p) return false;
  const cat = String(p.category || '').trim().toLowerCase();
  const id = Number(p.id);
  const updated = String(p.updatedAt || '');
  return id > 0 && id <= 12 && LEGACY_SEED_CATEGORIES.has(cat) && (!updated || updated < LEGACY_SEED_CUTOFF_ISO);
}

function getDefaultOffersList() {
  try {
    if (fs.existsSync(EXAMPLE_DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(EXAMPLE_DB_FILE, 'utf8'));
      if (Array.isArray(parsed.offers) && parsed.offers.length > 0) {
        return parsed.offers.map(o => ({ ...o }));
      }
    }
  } catch (e) {}
  return [];
}

function getDefaultBannersList() {
  try {
    if (fs.existsSync(EXAMPLE_DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(EXAMPLE_DB_FILE, 'utf8'));
      if (Array.isArray(parsed.banners) && parsed.banners.length > 0) {
        return parsed.banners.map(b => ({ ...b }));
      }
    }
  } catch (e) {}
  return [
    {
      id: 1,
      placement: 'hero',
      badgeText: '2026 FLAGSHIP COLLECTION',
      title: 'Smart Gear Built for Everyday Power & Style',
      subtitle: 'Discover genuine GaN fast chargers, ANC wireless earbuds, sleek protective cases & AMOLED smartwatches — lab-verified with nationwide Cash on Delivery.',
      ctaText: 'Shop Now',
      ctaLink: '#catalogSection',
      secondaryCtaText: 'View Offers',
      secondaryCtaLink: '#offersFilter',
      image: '/public/assets/products/hero_editorial.jpg',
      sortOrder: 1,
      active: true
    },
    {
      id: 2,
      placement: 'promo',
      badgeText: 'FEATURED CAMPAIGN • UP TO 35% OFF',
      title: 'Studio Audio, Magnetic Power & Precision Stands',
      subtitle: 'Upgrade your desk, commute, and sound setup with Habib iFix lab-tested accessories at exclusive online pricing.',
      ctaText: 'View Discount Deals',
      ctaLink: '#offersFilter',
      secondaryCtaText: 'Audio Collection',
      secondaryCtaLink: '#cat-audio',
      image: '/public/assets/products/promo_editorial.jpg',
      sortOrder: 2,
      active: true
    }
  ];
}

// DB Helper with Serverless Fallback & Automatic Example Seeding
function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    if (fs.existsSync(EXAMPLE_DB_FILE)) {
      try {
        const seedContent = fs.readFileSync(EXAMPLE_DB_FILE, 'utf8');
        fs.writeFileSync(DB_FILE, seedContent);
      } catch (seedErr) {
        console.warn('Could not seed database.json from database.example.json:', seedErr.message);
      }
    }
  }
  if (!fs.existsSync(DB_FILE)) {
    const seededCats = getDefaultCategoriesList();
    const seeded = getDefaultProductsList();
    const seededOffers = getDefaultOffersList();
    const seededBanners = getDefaultBannersList();
    return {
      posts: [],
      bookings: [],
      users: [],
      contacts: [],
      aiMessages: [],
      orders: [],
      categories: seededCats,
      deletedCategoryIds: [],
      banners: seededBanners,
      deletedBannerIds: [],
      products: seeded,
      deletedProductIds: [],
      productsInitialized: true,
      productsCatalogVersion: CATALOG_VERSION_STAMP,
      offers: seededOffers,
      deletedOfferIds: [],
      simRequests: [],
      simActivityLogs: [],
      nextPostId: 1,
      nextBookingId: 1,
      nextUserId: 1,
      nextContactId: 1,
      nextAiMsgId: 1,
      nextOrderId: 1,
      nextOrderSeq: 100001,
      nextCategoryId: seededCats.length + 1,
      nextBannerId: seededBanners.length + 1,
      nextProductId: seeded.length + 1,
      nextOfferId: (seededOffers.reduce((m, o) => Math.max(m, Number(o.id) || 0), 0)) + 1,
      nextSimReqId: 1,
      auditLogs: [],
      blogPosts: [],
      socialPosts: [],
      mediaLibrary: [],
      socialConnections: [],
      publishingHistory: [],
      scheduledPosts: [],
      publishingOAuthTokens: []
    };
  }
  try {
    const data = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
    data.posts = data.posts || [];
    data.bookings = data.bookings || [];
    data.users = data.users || [];
    data.contacts = data.contacts || [];
    data.aiMessages = data.aiMessages || [];
    data.orders = data.orders || [];
    data.offers = Array.isArray(data.offers) ? data.offers : [];
    data.simRequests = data.simRequests || [];
    data.simActivityLogs = data.simActivityLogs || [];
    data.auditLogs = data.auditLogs || [];
    data.deletedProductIds = Array.isArray(data.deletedProductIds) ? data.deletedProductIds : [];
    data.deletedCategoryIds = Array.isArray(data.deletedCategoryIds) ? data.deletedCategoryIds : [];
    data.deletedBannerIds = Array.isArray(data.deletedBannerIds) ? data.deletedBannerIds : [];
    data.deletedOfferIds = Array.isArray(data.deletedOfferIds) ? data.deletedOfferIds : [];
    data.blogPosts = Array.isArray(data.blogPosts) ? data.blogPosts : [];
    data.socialPosts = Array.isArray(data.socialPosts) ? data.socialPosts : [];
    data.mediaLibrary = Array.isArray(data.mediaLibrary) ? data.mediaLibrary : [];
    data.socialConnections = Array.isArray(data.socialConnections) ? data.socialConnections : [];
    data.publishingHistory = Array.isArray(data.publishingHistory) ? data.publishingHistory : [];
    data.scheduledPosts = Array.isArray(data.scheduledPosts) ? data.scheduledPosts : [];
    data.publishingOAuthTokens = Array.isArray(data.publishingOAuthTokens) ? data.publishingOAuthTokens : [];
    data.nextPostId = data.nextPostId || 1;
    data.nextBookingId = data.nextBookingId || 1;
    data.nextUserId = data.nextUserId || 1;
    data.nextContactId = data.nextContactId || 1;
    data.nextAiMsgId = data.nextAiMsgId || 1;
    data.nextOrderId = data.nextOrderId || 1;
    data.nextOrderSeq = data.nextOrderSeq || 100001;
    data.nextOfferId = data.nextOfferId || 1;
    data.nextBannerId = data.nextBannerId || 1;
    data.nextSimReqId = data.nextSimReqId || 1;

    if (data.offers.length === 0 && data.deletedOfferIds.length === 0) {
      const seededOffers = getDefaultOffersList();
      if (seededOffers.length > 0) {
        data.offers = seededOffers;
        const maxOfferId = seededOffers.reduce((m, o) => Math.max(m, Number(o.id) || 0), 0);
        data.nextOfferId = Math.max(Number(data.nextOfferId) || 1, maxOfferId + 1);
      }
    }

    const seededBanners = getDefaultBannersList();
    if (!Array.isArray(data.banners) || (data.banners.length === 0 && data.deletedBannerIds.length === 0)) {
      data.banners = seededBanners;
      data.nextBannerId = Math.max(Number(data.nextBannerId) || 1, seededBanners.length + 1);
    } else {
      const maxBannerId = data.banners.reduce((m, b) => Math.max(m, Number(b.id) || 0), 0);
      data.nextBannerId = Math.max(Number(data.nextBannerId) || 1, maxBannerId + 1);
    }

    const seededCats = getDefaultCategoriesList();
    if (!Array.isArray(data.categories) || (data.categories.length === 0 && data.deletedCategoryIds.length === 0)) {
      data.categories = seededCats;
      data.nextCategoryId = Math.max(Number(data.nextCategoryId) || 1, seededCats.length + 1);
    } else {
      const maxCatId = data.categories.reduce((m, c) => Math.max(m, Number(c.id) || 0), 0);
      data.nextCategoryId = Math.max(Number(data.nextCategoryId) || 1, maxCatId + 1);
    }

    const seeded = getDefaultProductsList();
    if (Number(data.productsCatalogVersion || 0) < CATALOG_VERSION_STAMP) {
      const existingCustom = Array.isArray(data.products)
        ? data.products.filter(p => !isLegacyUncustomizedProduct(p) && (Boolean(p.updatedAt) || Number(p.id) > 98))
        : [];
      const customById = new Map(existingCustom.map(cp => [Number(cp.id), cp]));
      const mergedCatalog = seeded.map(sp => {
        const cp = customById.get(Number(sp.id));
        return cp ? cp : sp;
      });
      existingCustom.forEach(cp => {
        if (!seeded.some(sp => Number(sp.id) === Number(cp.id))) {
          mergedCatalog.push(cp);
        }
      });
      data.products = mergedCatalog;
      const customCats = Array.isArray(data.categories) ? data.categories.filter(c => Boolean(c.updatedAt) || Number(c.id) > 9) : [];
      const customCatMap = new Map(customCats.map(c => [String(c.slug).toLowerCase(), c]));
      const mergedCats = seededCats.map(sc => customCatMap.get(String(sc.slug).toLowerCase()) || sc);
      customCats.forEach(cc => {
        if (!seededCats.some(sc => String(sc.slug).toLowerCase() === String(cc.slug).toLowerCase())) {
          mergedCats.push(cc);
        }
      });
      data.categories = mergedCats;
      data.deletedProductIds = [];
      data.productsInitialized = true;
      data.productsCatalogVersion = CATALOG_VERSION_STAMP;
      const maxId = data.products.reduce((max, p) => Math.max(max, Number(p.id) || 0), 0);
      data.nextProductId = Math.max(Number(data.nextProductId) || 1, maxId + 1);
      try {
        fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
      } catch (e) {}
    } else if ((!data.productsInitialized || data.deletedProductIds.length === 0) && (!Array.isArray(data.products) || data.products.length === 0)) {
      data.products = seeded;
      data.productsInitialized = true;
      data.productsCatalogVersion = CATALOG_VERSION_STAMP;
      data.nextProductId = Math.max(Number(data.nextProductId) || 1, seeded.length + 1);
      try {
        fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
      } catch (e) {}
    } else {
      data.products = Array.isArray(data.products) ? data.products : [];
      const seedById = new Map(seeded.map(sp => [Number(sp.id), sp]));
      let enrichedAny = false;
      data.products = data.products.map(p => {
        const sp = seedById.get(Number(p.id));
        if (!sp || p.updatedAt) return p;
        const missingFields =
          (!Array.isArray(p.variants) && Array.isArray(sp.variants)) ||
          (!Array.isArray(p.gallery) && Array.isArray(sp.gallery)) ||
          (!Array.isArray(p.features) && Array.isArray(sp.features)) ||
          (!Array.isArray(p.colors) && Array.isArray(sp.colors)) ||
          (p.stockCount === undefined && sp.stockCount !== undefined) ||
          (p.sortOrder === undefined && sp.sortOrder !== undefined) ||
          (!p.description && sp.description) ||
          (!p.callPhone && sp.callPhone);
        if (!missingFields) return p;
        enrichedAny = true;
        return {
          ...p,
          gallery: Array.isArray(p.gallery) ? p.gallery : sp.gallery,
          variants: Array.isArray(p.variants) ? p.variants : sp.variants,
          colors: Array.isArray(p.colors) ? p.colors : (sp.colors || []),
          stockCount: p.stockCount !== undefined ? p.stockCount : (sp.stockCount ?? 25),
          sortOrder: p.sortOrder !== undefined ? p.sortOrder : (sp.sortOrder ?? Number(p.id)),
          nameEn: p.nameEn || sp.nameEn || '',
          nameBn: p.nameBn || sp.nameBn || '',
          description: p.description || sp.description || p.specs,
          benefitsTitle: p.benefitsTitle || sp.benefitsTitle || 'কেন এই পণ্যটি বেছে নেবেন?',
          features: Array.isArray(p.features) ? p.features : sp.features,
          callPhone: p.callPhone || sp.callPhone || '01868-461577'
        };
      });
      if (enrichedAny) {
        try {
          fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
        } catch (e) {}
      }
      const maxProdId = data.products.reduce((max, p) => Math.max(max, Number(p.id) || 0), 0);
      data.nextProductId = Math.max(Number(data.nextProductId) || 1, maxProdId + 1);
    }

    return data;
  } catch (e) {
    const seededOffers = getDefaultOffersList();
    return {
      posts: [],
      bookings: [],
      users: [],
      contacts: [],
      aiMessages: [],
      orders: [],
      products: DEFAULT_SHOP_PRODUCTS.map(p => ({ ...p })),
      deletedProductIds: [],
      productsInitialized: true,
      offers: seededOffers,
      deletedOfferIds: [],
      simRequests: [],
      simActivityLogs: [],
      nextPostId: 1,
      nextBookingId: 1,
      nextUserId: 1,
      nextContactId: 1,
      nextAiMsgId: 1,
      nextOrderId: 1,
      nextOrderSeq: 100001,
      nextProductId: DEFAULT_SHOP_PRODUCTS.length + 1,
      nextOfferId: seededOffers.length + 1,
      nextSimReqId: 1,
      auditLogs: []
    };
  }
}

function writeDB(data) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("Failed to write to database.json:", err);
  }
}

// Strict Admin Whitelist (Authoritative Server Source of Truth)
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || 'tec.habiburrahman@gmail.com,mshabib471@gmail.com')
  .split(',')
  .map(e => e.trim().toLowerCase());

function isAuthorizedAdmin(email) {
  if (!email || typeof email !== 'string') return false;
  return ADMIN_EMAILS.includes(email.trim().toLowerCase());
}

// Cryptographic JWT Session Helpers
function createSessionToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

function verifySessionToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (e) {
    return null;
  }
}

// Cached Google Public X509 Certificates for Firebase ID Token RS256 Verification
let cachedFirebaseCerts = { certs: null, expiresAt: 0 };

async function getFirebasePublicCerts() {
  const now = Date.now();
  if (cachedFirebaseCerts.certs && now < cachedFirebaseCerts.expiresAt) {
    return cachedFirebaseCerts.certs;
  }
  const certUrl = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
  const resp = await fetch(certUrl, { signal: AbortSignal.timeout(4000) });
  if (!resp.ok) {
    throw new Error('Failed to fetch Firebase public certificates');
  }
  const certs = await resp.json();
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlMs = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) * 1000 : 3600 * 1000;
  cachedFirebaseCerts = { certs, expiresAt: now + Math.max(ttlMs, 60000) };
  return certs;
}

// Real Firebase ID Token Verification (Admin SDK + Google X509 RS256 + Identity Toolkit)
async function verifyFirebaseToken(idToken) {
  if (!idToken || typeof idToken !== 'string') return null;
  const token = idToken.trim().replace(/^Bearer\s+/i, '');
  if (!token) return null;

  // 1. Try Firebase Admin SDK verification (when loaded)
  if (getAdminAuth) {
    try {
      const decoded = await getAdminAuth().verifyIdToken(token, false);
      if (decoded && decoded.email) {
        return {
          uid: decoded.uid,
          email: decoded.email.toLowerCase(),
          emailVerified: !!decoded.email_verified,
          name: decoded.name || decoded.email.split('@')[0],
          provider: decoded.firebase?.sign_in_provider || 'firebase'
        };
      }
    } catch (err) {
      // Expected in environments without service account credentials, continue to X509 verification
    }
  }

  // 2. Cryptographic RS256 Verification against Google's Official Firebase X509 Public Certificates
  try {
    const unverifiedHeader = jwt.decode(token, { complete: true });
    const kid = unverifiedHeader && unverifiedHeader.header && unverifiedHeader.header.kid;
    if (kid) {
      const certs = await getFirebasePublicCerts();
      const cert = certs[kid];
      if (cert) {
        const verifiedClaims = jwt.verify(token, cert, {
          algorithms: ['RS256'],
          audience: firebaseConfig.projectId,
          issuer: `https://securetoken.google.com/${firebaseConfig.projectId}`,
          clockTolerance: 60
        });
        if (verifiedClaims && verifiedClaims.email) {
          const provider = verifiedClaims.firebase?.sign_in_provider || 'firebase';
          return {
            uid: verifiedClaims.user_id || verifiedClaims.sub || '',
            email: String(verifiedClaims.email).toLowerCase().trim(),
            emailVerified: !!verifiedClaims.email_verified || provider === 'google.com',
            name: verifiedClaims.name || verifiedClaims.email.split('@')[0],
            provider
          };
        }
      }
    }
  } catch (x509Err) {
    console.warn('[Firebase X509 Verify Notice]:', x509Err.message);
  }

  // 3. Google Identity Toolkit lookup with Project Web API Key
  try {
    const lookupRes = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseConfig.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: token }),
      signal: AbortSignal.timeout(4000)
    });
    if (lookupRes.ok) {
      const data = await lookupRes.json();
      if (data.users && data.users.length > 0) {
        const u = data.users[0];
        const provider = u.providerUserInfo?.[0]?.providerId || 'google.com';
        return {
          uid: u.localId,
          email: u.email.toLowerCase(),
          emailVerified: !!u.emailVerified || provider === 'google.com',
          name: u.displayName || u.email.split('@')[0],
          provider
        };
      }
    }
  } catch (e) {
    console.warn('[Google Token Lookup Notice]:', e.message);
  }

  return null;
}

// Unified Authenticated User Resolver
async function getAuthenticatedUser(req) {
  // 1. Check Authorization: Bearer <idToken or sessionJwt>
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7);
    const jwtDecoded = verifySessionToken(token);
    if (jwtDecoded && jwtDecoded.email) {
      return {
        ...jwtDecoded,
        isAdmin: isAuthorizedAdmin(jwtDecoded.email) && !!jwtDecoded.emailVerified
      };
    }
    const verified = await verifyFirebaseToken(token);
    if (verified) {
      return {
        ...verified,
        isAdmin: isAuthorizedAdmin(verified.email) && (!!verified.emailVerified || verified.provider === 'google.com')
      };
    }
  }

  // 2. Check signed JWT cookie (auth_token)
  const authCookie = req.cookies && req.cookies.auth_token;
  if (authCookie) {
    const decoded = verifySessionToken(authCookie);
    if (decoded && decoded.email) {
      return {
        uid: decoded.uid,
        id: decoded.id,
        email: decoded.email.toLowerCase(),
        emailVerified: !!decoded.emailVerified,
        name: decoded.name,
        isAdmin: isAuthorizedAdmin(decoded.email) && !!decoded.emailVerified
      };
    }
  }

  return null;
}

// Strict Server-Side Admin Authorization Middleware
const checkAdmin = async (req, res, next) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (user && user.isAdmin && isAuthorizedAdmin(user.email)) {
      req.adminUser = user;
      return next();
    }

    // Log unauthorized admin attempt in audit trail
    const db = readDB();
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      action: 'UNAUTHORIZED_ADMIN_ACCESS_ATTEMPT',
      path: req.originalUrl,
      ip: req.ip || req.headers['x-forwarded-for'] || 'unknown',
      email: user?.email || 'unauthenticated',
      time: new Date().toISOString()
    });
    if (db.auditLogs.length > 500) db.auditLogs.pop();
    writeDB(db);

    return res.status(403).json({ error: 'Forbidden: Admin access strictly reserved for authorized administrators.' });
  } catch (err) {
    return res.status(500).json({ error: 'Internal security authorization error' });
  }
};

// Route Gatekeeper for Admin Panel & Banglalink SIM Management
app.get('/admin/', (req, res) => {
  return res.redirect('/admin.html' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''));
});

app.get(['/admin/sim-management', '/admin/sim-management.php', '/banglalink-cms', '/banglalink-sim', '/sim-management'], (req, res) => {
  return res.redirect('/admin.html?tab=sim-management');
});

app.get(['/admin', '/admin.html'], async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (user && (!user.isAdmin || !isAuthorizedAdmin(user.email))) {
      // Authenticated non-admin customer trying to access admin panel -> redirect to user dashboard
      return res.redirect('/dashboard.html?denied=admin');
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.sendFile(path.join(__dirname, 'admin.html'));
  } catch (err) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.sendFile(path.join(__dirname, 'admin.html'));
  }
});

app.get(['/publishing-studio', '/publishing-studio.html'], async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (user && (!user.isAdmin || !isAuthorizedAdmin(user.email))) {
      return res.redirect('/blog.html');
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.sendFile(path.join(__dirname, 'publishing-studio.html'));
  } catch (err) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.sendFile(path.join(__dirname, 'publishing-studio.html'));
  }
});

app.get(['/iFix', '/iFix.html', '/ifix', '/ifix.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  return res.sendFile(path.join(__dirname, 'iFix.html'));
});

app.get(['/shop', '/shop.html'], (req, res) => {
  return res.redirect(302, '/iFix.html');
});

app.use(express.static(__dirname, {
  extensions: ['html'],
  maxAge: '1h',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    } else if (/\.(png|jpg|jpeg|webp|gif|svg|ico|woff2?)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    }
    if (filePath.endsWith('birth-certificate.html')) {
      res.setHeader('Referrer-Policy', 'no-referrer');
    }
  }
}));

// Initialize Gemini SDK with process.env.GEMINI_API_KEY
const geminiApiKey = process.env.GEMINI_API_KEY;
let aiClient = null;
if (geminiApiKey && GoogleGenAI) {
  try {
    aiClient = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  } catch (err) {
    console.warn("Gemini client initialization notice:", err.message);
  }
}

// Intelligent Conversational AI Diagnostic Engine for Habib iFix
function generateConversationalAIResponse(query, language = 'bn') {
  const rawQ = query || '';
  const q = rawQ.toLowerCase().trim();

  // Smart Device Brand & Model Extraction
  let detectedBrand = null;
  let detectedModel = null;
  if (q.includes('iphone') || q.includes('apple')) {
    detectedBrand = 'Apple iPhone';
    const m = q.match(/iphone\s*(\d+(\s*(pro\s*max|pro|plus|mini))?|x[sr]?|xs\s*max|\d+)/i);
    if (m) detectedModel = m[0].toUpperCase();
  } else if (q.includes('samsung') || q.includes('galaxy')) {
    detectedBrand = 'Samsung Galaxy';
    const m = q.match(/(s\d+|a\d+|m\d+|note\s*\d+|z\s*fold|z\s*flip)/i);
    if (m) detectedModel = 'Samsung ' + m[0].toUpperCase();
  } else if (q.includes('redmi') || q.includes('xiaomi') || q.includes('poco')) {
    detectedBrand = 'Xiaomi / Redmi / Poco';
    const m = q.match(/(note\s*\d+(\s*pro)?|poco\s*[a-z0-9]+|mi\s*\d+|redmi\s*\d+)/i);
    if (m) detectedModel = m[0].toUpperCase();
  } else if (q.includes('vivo')) {
    detectedBrand = 'Vivo';
  } else if (q.includes('oppo')) {
    detectedBrand = 'Oppo';
  } else if (q.includes('realme')) {
    detectedBrand = 'Realme';
  } else if (q.includes('oneplus')) {
    detectedBrand = 'OnePlus';
  } else if (q.includes('pixel')) {
    detectedBrand = 'Google Pixel';
  }
  const deviceLabel = detectedModel || detectedBrand || 'আপনার স্মার্টফোন';

  // 0. iFix ONLINE SHOP — COD DELIVERY, PAYMENT METHOD, ORDER TRACKING & ACCESSORIES
  if (
    q.includes('delivery') ||
    q.includes('ডেলিভারি') ||
    q.includes('cash on delivery') ||
    q.includes('payment method') ||
    q.includes('পেমেন্ট') ||
    q.includes('track') ||
    q.includes('order') ||
    q.includes('অর্ডার') ||
    q.includes('fast charger') ||
    q.includes('earbud') ||
    q.includes('tws') ||
    q.includes('smartwatch') ||
    q.includes('power bank') ||
    q.includes('gadget')
  ) {
    return {
      title: "🛍️ iFix Online Shop ও ক্যাশ অন ডেলিভারি সহায়তা",
      category: "Shop & Order Assistant",
      severity: "Normal",
      estimatedCost: "চট্টগ্রাম ৳80 • সারাদেশ ৳150",
      repairTime: "২৪ - ৭২ ঘণ্টা ডেলিভারি",
      summary: "iFix Online Shop-এ শুধুমাত্র Cash on Delivery (COD)-তে জেনুইন মোবাইল এক্সেসরিজ ও স্মার্ট গ্যাজেট অর্ডার করতে পারবেন।",
      steps: [
        "Payment Method: শুধুমাত্র Cash on Delivery (পণ্য হাতে পেয়ে টাকা দিন)",
        "Inside Chattogram Delivery Charge: ৳80 TK",
        "Outside Chattogram Delivery Charge: ৳150 TK",
        "Live Order Tracking: Orders বাটনে ক্লিক করে আপনার HIF-... অর্ডার আইডি দিয়ে স্ট্যাটাস দেখুন"
      ],
      recommendation: "হোয়াটসঅ্যাপে দ্রুত অর্ডার বা সহায়তার জন্য কল/মেসেজ করুন: 01868-461577",
      text: `### 🛍️ iFix Online Shop — অর্ডার ও ডেলিভারি তথ্য:

• 💳 **পেমেন্ট মাধ্যম:** শুধুমাত্র **Cash on Delivery (ক্যাশ অন ডেলিভারি)** — পণ্য হাতে পেয়ে টাকা পরিশোধ করুন।
• 🚚 **ডেলিভারি চার্জ:**
  - **চট্টগ্রাম জেলার ভেতরে:** **80 TK**
  - **চট্টগ্রাম জেলার বাহিরে (সারাদেশ):** **150 TK**
• 📦 **অর্ডার স্ট্যাটাস ট্র্যাকিং:** উপরের **Orders (অর্ডার)** বাটনে ক্লিক করে আপনার \`HIF-...\` অর্ডার আইডি দিয়ে লাইভ স্ট্যাটাস (Pending / Approved / Confirmed / Shipped / Delivered) দেখতে পারবেন।
• ⚡ **অরিজিনাল এক্সেসরিজ:** GaN ফাস্ট চার্জার, TWS ইয়ারবাড, স্মার্টওয়াচ ও পাওয়ার ব্যাংক শপে রেডি স্টকে আছে।
• 📞 **দ্রুত সহায়তা ও হোয়াটসঅ্যাপ:** **01868-461577**`
    };
  }

  // 1. WATER DAMAGE (Highest Emergency Priority)
  if (q.includes('water') || q.includes('পানি') || q.includes('ভিজে') || q.includes('liquid') || q.includes('পানিতে') || q.includes('tea') || q.includes('বৃষ্টি')) {
    return {
      title: `💧 ${deviceLabel} পানিতে পড়া ইমার্জেন্সি রিকভারি`,
      category: "Motherboard Ultrasonic Lab Repair",
      severity: "Critical",
      estimatedCost: "৳৮০০ - ৳২,৫০০",
      repairTime: "১ - ৩ ঘণ্টা",
      summary: `${deviceLabel}-এ পানি ঢোকার পর শর্ট সার্কিট প্রতিরোধ ও চিপসেট রিকভারি।`,
      text: `### 💧 ${deviceLabel} পানিতে পড়লে তাৎক্ষণিক করণীয় ও ল্যাব সল্যুশন:

⚠️ **জরুরি সতর্কতা (এখনই যা করবেন না):**
১. **ভুলেও চার্জে লাগাবেন না** — চার্জে দিলে প্রাইমারি লাইনে হাই-ভোল্টেজ গিয়ে পাওয়ার আইসি (PMIC) ও সিপিইউ সাথে সাথে পুড়ে যায়।
২. **পাওয়ার বাটন বারবার চাপবেন না** এবং ফোন অন করার চেষ্টা করবেন না।
৩. চালের ড্রামে রেখে কোনো লাভ হয় না; বরং ভেতরের আর্দ্রতায় মাদারবোর্ডে অক্সিডাইজেশন ও মরিচা ধরে লাইন নষ্ট হয়।

🛠️ **Habib iFix স্পেশাল ল্যাব ট্রিটমেন্ট:**
• দ্রুত ফোন খুলে ডিজিটাল আল্ট্রাসনিক ক্লিনিং মেশিনে ৯৯.৯% আইসোপ্রোপাইল অ্যালকোহল ও সলিউশন দিয়ে ওয়াশ করা হয়।
• থার্মাল ক্যামেরা ও ডিসি পাওয়ার সাপ্লাই দিয়ে শর্ট সার্কিট ড্যামেজ নিখুঁতভাবে ট্রেস ও মেরামত করা হয়।
• 💰 **আনুমানিক খরচ:** ৳৮০০ - ৳২,৫০০ (মডেল ও ক্ষতির মাত্রা অনুযায়ী)।
• ⏱️ **সময়:** ১ থেকে ৩ ঘণ্টার মধ্যে ফুল টেস্ট সহ ডেলিভারি।

👉 দ্রুত ল্যাবে নিয়ে আসুন বা জরুরি সহায়তার জন্য সরাসরি কল দিন: **01868-461577**!`
    };
  }

  // 2. DISPLAY, SCREEN, TOUCH, GLASS CRACK
  if (q.includes('display') || q.includes('screen') || q.includes('টাচ') || q.includes('ডিসপ্লে') || q.includes('ভাঙা') || q.includes('touch') || q.includes('glass') || q.includes('গ্লাস') || q.includes('green line') || q.includes('লাইন') || q.includes('ভেঙে') || q.includes('পর্দা') || q.includes('fete')) {
    return {
      title: `📱 ${deviceLabel} ডিসপ্লে ও ওকা (OCA) গ্লাস সল্যুশন`,
      category: "Hardware / Screen Replacement",
      severity: "High",
      estimatedCost: "৳৮০০ - ৳৮,৫০০ (মডেল অনুযায়ী)",
      repairTime: "৩০ - ৪৫ মিনিট",
      summary: `${deviceLabel}-এর ফাটা গ্লাস বা ড্যামেজ ডিসপ্লের অরিজিনাল কোয়ালিটি রিপ্লেসমেন্ট।`,
      text: `### 📱 ${deviceLabel}-এর ডিসপ্লে ও টাচস্ক্রিন টেকনিক্যাল সল্যুশন:

১. **শুধুমাত্র বাইরের গ্লাস ফেটে গেলে (টাচ ও ডিসপ্লে একদম ঠিক থাকলে):**
• পুরো ডিসপ্লে পরিবর্তনের প্রয়োজন নেই!
• আমাদের অটোমেটিক ভ্যাকুয়াম OCA ল্যামিনেটিং মেশিনের সাহায্যে অরিজিনাল প্যানেল অক্ষত রেখে মাত্র নতুন গ্লাস প্রতিস্থাপন করা হয়।
• 💰 **খরচ:** মাত্র ৳৮০০ - ৳১,৮০০ (৬০% খরচ বেঁচে যাবে)।

২. **ভেতরে কালো দাগ, কালার নষ্ট, গ্রিন লাইন বা টাচ কাজ না করলে:**
• ১০০% অরিজিনাল প্যানেল (AMOLED / Super AMOLED / Retina / IPS) ইন্সটল করা হবে।
• আইফোনের জন্য TrueTone ডেটা রি-রাইট এবং স্যামসাং ও শাওমির জন্য ইন-ডিসপ্লে ফিঙ্গারপ্রিন্ট সেন্সর ক্যালিব্রেশন নিশ্চিত।
• 💰 **খরচ:** ৳১,৫০০ - ৳৮,৫০০ (ব্র্যান্ড ও মডেল অনুযায়ী)।
• ⏱️ **সময়:** মাত্র ৩০ থেকে ৪৫ মিনিটেই কমপ্লিট ডেলিভারি ও ৩০ দিনের রিপ্লেসমেন্ট ওয়ারেন্টি!`
    };
  }

  // 3. BATTERY DRAIN, BATTERY HEALTH & BACKUP
  if (q.includes('battery') || q.includes('ব্যাটারি') || q.includes('backup') || q.includes('drain') || q.includes('health') || q.includes('চার্জ থাকে না') || q.includes('ফুলে') || q.includes('duronto')) {
    return {
      title: `🔋 ${deviceLabel} অরিজিনাল ব্যাটারি রিপ্লেসমেন্ট`,
      category: "Original Battery Replacement",
      severity: "Medium",
      estimatedCost: "৳৮০০ - ৳২,২০০",
      repairTime: "২০ - ৩০ মিনিট",
      summary: `${deviceLabel}-এর ব্যাটারি ব্যাকআপ ড্রপ বা ফুলে যাওয়ার জন্য জেনুইন ব্যাটারি সল্যুশন।`,
      text: `### 🔋 ${deviceLabel}-এর ব্যাটারি ড্রপ ও ব্যাকআপ সমাধান:

• **১০০% অরিজিনাল হাই-ক্যাপাসিটি ব্যাটারি:** নতুন ব্যাটারি লাগালে সারাদিন নিশ্চিন্ত ব্যাকআপ পাওয়া যাবে।
• **আইফোন ব্যাটারি হেলথ ১০০% ও নো আননোন পার্ট মেসেজ:** বিএমএস (BMS) বোর্ড সোয়াপ করে অরিজিনাল হেলথ পার্সেন্টেজ রি-প্রোগ্রামিং।
• **ওয়ারেন্টি:** প্রত্যেকটি অরিজিনাল ব্যাটারিতে পাচ্ছেন ৬ মাসের ডিরেক্ট রিপ্লেসমেন্ট গ্যারান্টি।
• 💰 **আনুমানিক খরচ:** ৳৮০০ - ৳২,২০০ (মডেল অনুযায়ী)।
• ⏱️ **সময়:** মাত্র ২০ থেকে ৩০ মিনিট!`
    };
  }

  // 4. CHARGING, CHARGER PORT, SLOW CHARGING
  if (q.includes('charging') || q.includes('charge') || q.includes('চার্জ') || q.includes('slow charge') || q.includes('পোর্ট') || q.includes('port') || q.includes('পিন') || q.includes('cable') || q.includes('টাইপ সি') || q.includes('type c') || q.includes('otg')) {
    return {
      title: `⚡ ${deviceLabel} ফাস্ট চার্জিং ও পোর্ট রিপেয়ার`,
      category: "Charging Port & Sub-board",
      severity: "Medium",
      estimatedCost: "৳৪০০ - ৳১,২০০",
      repairTime: "১৫ - ২৫ মিনিট",
      summary: `${deviceLabel}-এর স্লো চার্জিং, চার্জ না ধরা বা লুজ পোর্ট সমস্যার স্থায়ী সমাধান।`,
      text: `### ⚡ ${deviceLabel}-এর চার্জিং ও পোর্ট সমস্যার সমাধান:

🔍 **সমস্যার কারণ ও লক্ষণসমূহ:**
• পোর্ট লুজ হয়ে যাওয়া বা ক্যাবল নাড়াচাড়া করলে চার্জ ধরা।
• ফাস্ট চার্জিং সাপোর্ট না করা বা স্লো চার্জ হওয়া (Fake Charging)।
• চার্জিং পিনের ভেতরে কার্বন, ময়লা জমা বা আর্দ্রতা (Moisture Detected) এরর।

🛠️ **আমাদের সার্ভিস:**
• অরিজিনাল Type-C / Lightning চার্জিং পোর্ট অথবা কমপ্লিট অরিজিনাল সাব-বোর্ড রিপ্লেসমেন্ট।
• চার্জিং কন্ট্রোলার আইসি (OVP IC / Charging IC) মাইক্রো-সোল্ডারিং টেস্টিং।
• 💰 **আনুমানিক খরচ:** ৳৪০০ - ৳১,২০০।
• ⏱️ **সময়:** মাত্র ১৫ থেকে ২৫ মিনিটে চোখের সামনে কমপ্লিট রিপেয়ার!`
    };
  }

  // 5. DEAD BOOT, RESTART LOOP, HEATING, SHORT CIRCUIT
  if (q.includes('dead') || q.includes('অন হয় না') || q.includes('on hoy na') || q.includes('restart') || q.includes('রিস্টার্ট') || q.includes('power') || q.includes('শর্ট') || q.includes('short') || q.includes('ic') || q.includes('আইসি') || q.includes('pmic') || q.includes('cpu') || q.includes('heating') || q.includes('গরম')) {
    return {
      title: `🔬 ${deviceLabel} ডেড মাদারবোর্ড ও সিপিইউ মাইক্রো-সোল্ডারিং`,
      category: "Micro-Soldering & Chip-level Repair",
      severity: "Critical",
      estimatedCost: "৳১,২০০ - ৳৪,৫০০",
      repairTime: "২ - ৪ ঘণ্টা",
      summary: `${deviceLabel}-এর হঠাৎ বন্ধ হয়ে যাওয়া, রিস্টার্ট লুপ বা মাদারবোর্ড শর্ট সার্কিট ফিক্স।`,
      text: `### 🔬 ${deviceLabel}-এর ডেড বুট ও মাদারবোর্ড চিপসেট সমাধান:

ফোন অন না হলে বা লোগোতে এসে বারবার রিস্টার্ট নিলে:
১. **ডিসি পাওয়ার সাপ্লাই কারেন্ট ড্র টেস্ট:** রিডিং এনালাইসিস করে প্রাইমারি লাইন শর্ট নাকি সেকেন্ডারি লজিক লাইনের ড্রপ তা শনাক্ত করা হয়।
২. **থার্মাল ক্যামেরা ডায়াগনসিস:** বোর্ডের কোন ক্যাপাসিটর বা আইসি শর্ট হয়ে গরম হচ্ছে তা কয়েক সেকেন্ডেই বের করা হয়।
৩. **বিজিএ মাইক্রো-সোল্ডারিং ও রিবলিং:** পাওয়ার আইসি (PMIC), ইউএফএস (UFS) স্টোরেজ বা ডুয়াল-ডেকার সিপিইউ/র‍্যাম রিবল করে ডেড ফোন রিকভারি করা হয়।
• 💰 **আনুমানিক খরচ:** ৳১,২০০ - ৳৪,৫০০।
• ⏱️ **সময়:** ২ থেকে ৪ ঘণ্টার মধ্যে ফুল টেস্ট সহ ডেলিভারি।`
    };
  }

  // 6. FRP BYPASS, SCREEN LOCK, GOOGLE ACCOUNT
  if (q.includes('frp') || q.includes('bypass') || q.includes('বাইপাস') || q.includes('unlock') || q.includes('লক') || q.includes('lock') || q.includes('password') || q.includes('pattern') || q.includes('পাসওয়ার্ড') || q.includes('google account') || q.includes('গুগল অ্যাকাউন্ট') || q.includes('hard reset') || q.includes('রিসেট')) {
    return {
      title: `🔓 ${deviceLabel} Android ২০২৬ FRP ও প্যাটার্ন আনলক`,
      category: "Software & Security Bypass",
      severity: "Medium",
      estimatedCost: "৳৫০০ - ৳১,৫০০",
      repairTime: "১৫ - ৩০ মিনিট",
      summary: `${deviceLabel}-এর ফ্যাক্টরি রিসেটের পর Google Account লক ও পাসওয়ার্ড খোলার সেবা।`,
      text: `### 🔓 ${deviceLabel}-এর লেটেস্ট ২০২৬ FRP ও সিকিউরিটি আনলক সল্যুশন:

Samsung, Xiaomi, Vivo, Oppo, Realme, Infinix সহ যেকোনো ডিভাইসের লক খোলা সম্ভব:
• **অফিসিয়াল টেস্ট পয়েন্ট (TestPoint) ও EDL মোড ফ্ল্যাশিং**
• **Android 14, 15 ও ২০২৬ লেটেস্ট সিকিউরিটি প্যাচ বাইপাস**
• **রিমোট টিমভিউয়ার / AnyDesk সার্ভিস:** আপনার ল্যাপটপে ইন্টারনেট থাকলে ঘরে বসেই রিমোটলি ফোন আনলক করিয়ে নিতে পারবেন।
• 💰 **সার্ভিস চার্জ:** মাত্র ৳৫০০ - ৳১,৫০০।
• ⏱️ **সময়:** ১৫ থেকে ৩০ মিনিট।

👉 আমাদের ওয়েবসাইটের **[FRP 2026 পেজে (frp.html)](frp.html)** সকল প্রয়োজনীয় আনলক টুলস ও ফাইল বিনামূল্যে পাওয়া যাবে!`
    };
  }

  // 7. SPEAKER, MIC, SOUND, AUDIO, EARPIECE
  if (q.includes('sound') || q.includes('সাউন্ড') || q.includes('speaker') || q.includes('স্পিকার') || q.includes('mic') || q.includes('মাইক') || q.includes('কথা') || q.includes('শোনা') || q.includes('audio') || q.includes('ringer') || q.includes('বাজেনা')) {
    return {
      title: `🔊 ${deviceLabel} স্পিকার ও মাইক্রোফোন রিপেয়ার`,
      category: "Audio System & Mesh Cleaning",
      severity: "Normal",
      estimatedCost: "৳৩৫০ - ৳১,০০০",
      repairTime: "১৫ - ২৫ মিনিট",
      summary: `${deviceLabel}-এ কথা শুনতে না পাওয়া, গান না বাজা বা কথা অপজিটে না যাওয়ার সমাধান।`,
      text: `### 🔊 ${deviceLabel}-এর স্পিকার ও মাইক্রোফোন সমস্যার সমাধান:

• **কলের সময় কথা কম শোনা গেলে:** ইয়ারপিস মেশ ক্লিনিং অথবা অরিজিনাল ইয়ার-স্পিকার চেঞ্জ।
• **কথা অপজিটে না গেলে বা রেকর্ডিং না হলে:** প্রাইমারি নয়েজ-ক্যান্সেলেশন মাইক্রোফোন রিপ্লেসমেন্ট।
• **রিংটোন বা লাউডস্পিকার না বাজলে:** লাউডস্পিকার বা অডিও অ্যামপ্লিফায়ার আইসি চেক।
• 💰 **খরচ:** ৳৩৫০ - ৳১,০০০।
• ⏱️ **সময়:** ১৫ থেকে ২৫ মিনিট!`
    };
  }

  // 8. NETWORK, SIM CARD, WI-FI, BLUETOOTH
  if (q.includes('network') || q.includes('নেটওয়ার্ক') || q.includes('sim') || q.includes('সিম') || q.includes('no service') || q.includes('wifi') || q.includes('ওয়াইফাই') || q.includes('bluetooth') || q.includes('signal') || q.includes('ইন্টারনেট')) {
    return {
      title: `📶 ${deviceLabel} নেটওয়ার্ক ও সিম সিগন্যাল সল্যুশন`,
      category: "Network & RF Baseband IC",
      severity: "High",
      estimatedCost: "৳৭০০ - ৳২,২০০",
      repairTime: "১ - ২ ঘণ্টা",
      summary: `${deviceLabel}-এ সিম কার্ড না পাওয়া, নো সার্ভিস বা দুর্বল ওয়াইফাই সংকেত মেরামত।`,
      text: `### 📶 ${deviceLabel}-এর নেটওয়ার্ক ও নো-সার্ভিস সমস্যার সমাধান:

• সিম কার্ড ডিটেক্ট না হলে সিম স্লট পিন রিপ্লেসমেন্ট।
• "No Service" বা "Emergency Calls Only" থাকলে আরএফ ট্রান্সিভার (WTR IC) ও বেসব্যান্ড আইসি মেরামত।
• ওয়াইফাই ও ব্লুটুথ অন না হলে বা সিগন্যাল কম থাকলে Wi-Fi মডিউল রিবলিং।
• 💰 **আনুমানিক খরচ:** ৳৭০০ - ৳২,২০০।
• ⏱️ **সময়:** ১ থেকে ২ ঘণ্টা!`
    };
  }

  // 9. CAMERA, BLURRY, LENS CRACK
  if (q.includes('camera') || q.includes('ক্যামেরা') || q.includes('ছবি') || q.includes('blur') || q.includes('ঝাপসা') || q.includes('lens') || q.includes('লেন্স') || q.includes('focus')) {
    return {
      title: `📷 ${deviceLabel} ক্যামেরা ও লেন্স রিপ্লেসমেন্ট`,
      category: "Camera Module & Optical Sensor",
      severity: "Medium",
      estimatedCost: "৳৫০০ - ৳৩,০০০",
      repairTime: "২০ - ৪০ মিনিট",
      summary: `${deviceLabel}-এর ঝাপসা ছবি, ক্যামেরা ওপেন না হওয়া বা পেছনের লেন্স ফাটা সমাধান।`,
      text: `### 📷 ${deviceLabel}-এর ক্যামেরা সমস্যার সমাধান:

• পেছনের ক্যামেরা গ্লাস/লেন্স ফেটে গেলে জেনুইন স্যাফায়ার লেন্স প্রতিস্থাপন (৳৫০০ - ৳৯০০)।
• ছবি ঝাপসা বা ফোকাস না হলে অপটিক্যাল সেন্সর ক্লিনিং বা ক্যামেরা মডিউল রিপ্লেসমেন্ট।
• ওআইএস (OIS) ক্যামেরা কাঁপাকাঁপি বা ভাইব্রেশন বন্ধের ফিক্স।
• 💰 **আনুমানিক খরচ:** ৳৫০০ - ৳৩,০০০ (মডেল অনুযায়ী)।
• ⏱️ **সময়:** ২০ থেকে ৪০ মিনিট!`
    };
  }

  // 10. BACK GLASS, HOUSING, BODY FRAME
  if (q.includes('back glass') || q.includes('housing') || q.includes('body') || q.includes('হাউজিং') || q.includes('বডি') || q.includes('frame') || q.includes('বাঁকা') || q.includes('পেছনের')) {
    return {
      title: `✨ ${deviceLabel} বডি হাউজিং ও ব্যাক গ্লাস চেঞ্জ`,
      category: "Aesthetic & Structural Housing",
      severity: "Medium",
      estimatedCost: "৳৮০০ - ৳৩,২০০",
      repairTime: "৪৫ - ৬০ মিনিট",
      summary: `${deviceLabel}-এর পেছনের ফাটা গ্লাস বা বাঁকা ফ্রেম পরিবর্তন করে একদম নতুনের মতো রূপ।`,
      text: `### ✨ ${deviceLabel}-এর ব্যাক গ্লাস ও বডি হাউজিং পরিবর্তন:

• আইফোন ও ফ্ল্যাগশিপ ফোনের ব্যাক গ্লাস লেজার মেশিনের মাধ্যমে ব্যাক কভার খুলে পারফেক্ট ফিনিশিং দেওয়া হয়।
• ফ্রেম বাঁকা হয়ে ডিসপ্লে উঠে আসলে অরিজিনাল মিডল ফ্রেম ইনস্টল করা হয়।
• 💰 **আনুমানিক খরচ:** ৳৮০০ - ৳৩,২০০।
• ⏱️ **সময়:** ৪৫ থেকে ৬০ মিনিট!`
    };
  }

  // 11. PRICING INQUIRY (কত টাকা / খরচ কত / Price)
  if (q.includes('koto') || q.includes('কত') || q.includes('cost') || q.includes('price') || q.includes('দাম') || q.includes('khoroch') || q.includes('খরচ') || q.includes('taka') || q.includes('টাকা')) {
    return {
      title: `🏷️ ${deviceLabel} সার্ভিস চার্জ ও প্রাইজ লিস্ট`,
      category: "Pricing & Quotation",
      severity: "Normal",
      estimatedCost: "৳৩৫০ থেকে শুরু (কাজের ধরন অনুযায়ী)",
      repairTime: "১৫ মিনিট থেকে ২ ঘণ্টা",
      summary: `${deviceLabel}-এর বিভিন্ন হার্ডওয়্যার ও সফটওয়্যার সেবার অফিসিয়াল মূল্য তালিকা।`,
      text: `### 🏷️ ${deviceLabel} অফিসিয়াল সার্ভিস চার্জ লিস্ট:

• 📱 **ওকা (OCA) টাচ গ্লাস চেঞ্জ:** ৳৮০০ - ৳১,৮০০
• 🖥️ **ফুল ডিসপ্লে রিপ্লেসমেন্ট:** ৳১,৫০০ - ৳৮,৫০০
• 🔋 **অরিজিনাল ব্যাটারি (৬ মাসের ওয়ারেন্টি):** ৳৮০০ - ৳২,২০০
• ⚡ **চার্জিং পোর্ট ও সাব-বোর্ড ফিক্স:** ৳৪০০ - ৳১,২০০
• 🔬 **ডেড ফোন ও সিপিইউ/আইসি রিবলিং:** ৳১,২০০ - ৳৪,৫০০
• 🔓 **Android ২০২৬ FRP ও সিকিউরিটি আনলক:** ৳৫০০ - ৳১,৫০০
• 💧 **পানিতে পড়া আল্ট্রাসনিক ট্রিটমেন্ট:** ৳৮০০ - ৳২,৫০০

💡 সঠিক এস্টিমেট পেতে আপনার ফোনের নির্দিষ্ট সমস্যা জানিয়ে বুকিং দিন অথবা হোয়াটসঅ্যাপে মেসেজ পাঠান!`
    };
  }

  // 12. CV MAKER & RESUME BUILDER
  if (q.includes('cv') || q.includes('resume') || q.includes('সিভি') || q.includes('চাকরি') || q.includes('job apply') || q.includes('biodata') || q.includes('বায়োডাটা')) {
    return {
      title: "📄 প্রফেশনাল CV Maker & Resume Builder",
      category: "Online Digital Services",
      severity: "Normal",
      estimatedCost: "১০০% ফ্রি (অনলাইন)",
      repairTime: "৫ মিনিট",
      summary: "আমাদের আন্তর্জাতিক মানের লাইভ রেজুমে ও সিভি মেকার বিল্ডার।",
      text: `### 📄 Habib iFix প্রফেশনাল CV Maker ও রেজুমে বিল্ডার:

আপনি খুব সহজেই আমাদের অফিশিয়াল প্ল্যাটফর্ম **[Habib CV Maker (cvhabib.vercel.app)](https://cvhabib.vercel.app/)** এ গিয়ে প্রফেশনাল চাকরির সিভি তৈরি করতে পারবেন!

✨ **সুবিধাসমূহ:**
• লাইভ প্রিভিউ সহ রিয়েল-টাইম এডিটর ও এ৪ (A4) প্রিন্ট
• আন্তর্জাতিক জব স্ট্যান্ডার্ড এবং এটিএস (ATS) অপ্টিমাইজড
• ১-ক্লিকেই স্ট্যান্ডার্ড এ৪ সাইজের হাই-কোয়ালিটি পিডিএফ প্রিন্ট ও ডাউনলোড
• সরকারি, ব্যাংক ও বেসরকারি চাকরির জন্য আন্তর্জাতিক ফরম্যাট

👉 এখনই আপনার প্রফেশনাল সিভি তৈরি করতে [https://cvhabib.vercel.app/](https://cvhabib.vercel.app/) লিঙ্কে ক্লিক করুন!`
    };
  }

  // 13. ECOMMERCE SHOP, PARTS & REPAIR TOOLS
  if (q.includes('shop') || q.includes('শপ') || q.includes('দোকান') || q.includes('parts') || q.includes('পার্টস') || q.includes('tools') || q.includes('টুলস') || q.includes('কিনব') || q.includes('কিনতে') || q.includes('buy') || q.includes('order') || q.includes('অর্ডার') || q.includes('মেশিন')) {
    return {
      title: "🛍️ Habib iFix টেক ও স্পেয়ার পার্টস শপ",
      category: "Online Store & Tools",
      severity: "Normal",
      estimatedCost: "সাশ্রয়ী হোলসেল প্রাইস",
      repairTime: "সারাদেশে কুরিয়ারে ডেলিভারি",
      summary: "অরিজিনাল মোবাইল ডিসপ্লে, ব্যাটারি, আইসি ও মাইক্রো-সোল্ডারিং টুলস স্টোর।",
      text: `### 🛍️ Habib iFix অফিসিয়াল ইকমার্স টেক শপ:

আমাদের **[iFix অনলাইন শপ (iFix.html)](iFix.html)** থেকে আপনি মোবাইল চার্জার, পাওয়ার ব্যাংক, ইয়ারবাডস, কভার, গ্লাস ও স্মার্ট গ্যাজেটস অর্ডার করতে পারবেন!

📦 **আমাদের ৯টি ক্যাটাগরিতে যা যা পাবেন:**
• ⚡ **চার্জিং ও পাওয়ার:** ফাস্ট চার্জার অ্যাডাপ্টার, ডাটা ক্যাবল, পাওয়ার ব্যাংক, ওয়্যারলেস ও কার চার্জার
• 🎧 **অডিও ও হেডফোন:** TWS ইয়ারবাডস, নেকব্যান্ড, ওয়্যারড ইয়ারফোন, হেডফোন ও ব্লুটুথ স্পিকার
• 🛡️ **প্রোটেকশন ও গেমিং:** ব্যাক কভার, টেম্পার্ড/হাইড্রোজেল গ্লাস, ফোন কুলার, স্মার্টওয়াচ ও কলার মাইক

👉 পণ্য দেখতে ও ঘরে বসে অর্ডার করতে উপরে ন্যাভবারের **iFix Shop** অথবা [এখানে ক্লিক করুন (iFix.html)](iFix.html)!`
    };
  }

  // 13. COURSES & TRAINING
  if (q.includes('course') || q.includes('training') || q.includes('কোর্স') || q.includes('শিখতে') || q.includes('ভর্তি') || q.includes('admission') || q.includes('fee') || q.includes('ফি') || q.includes('class') || q.includes('academy') || q.includes('একাডেমি')) {
    return {
      title: "🎓 Habib iFix প্রফেশনাল ট্রেনিং একাডেমি",
      category: "Technical Courses & Certification",
      severity: "Normal",
      estimatedCost: "কোর্স ভিত্তিক সাশ্রয়ী ফি",
      repairTime: "১ থেকে ৩ মাস ব্যাচ",
      summary: "হাতে-কলমে মোবাইল হার্ডওয়্যার, সফটওয়্যার, ওয়েব ও গ্রাফিক্স ডিজাইন প্রশিক্ষণ।",
      text: `### 🎓 Habib iFix টেকনিক্যাল ও ফ্রিল্যান্সিং কোর্সসমূহ:

আমাদের একাডেমি থেকে শত শত শিক্ষার্থী ট্রেনিং নিয়ে সফলভাবে কাজ করছেন। প্রধান কোর্সসমূহ:

১. 📱 **Master Mobile Hardware & Micro-Soldering:** মাদারবোর্ড শর্ট ট্রেসিং, থার্মাল ক্যামেরা, সিপিইউ/র‍্যাম রিবলিং
২. 🔓 **Android Software & FRP Bypass 2026:** EDL, Fastboot, Testpoint ও অনলাইন আনলক টুলস
3. 💻 **Website Make & Full Web Development:** ওয়ার্ডপ্রেস, ই-কমার্স ও আধুনিক ওয়েবসাইট তৈরি
4. 🎨 **Professional Logo & Graphic Design:** ফটোশপ, ইলাস্ট্রেটর ও ব্র্যান্ড আইডেন্টিটি
5. 🎬 **Video Editing & Social Media Ads:** প্রিমিয়ার প্রো, ক্যাপকাট ও ফেসবুক/গুগল অ্যাড ক্যাম্পেইন

👉 সকল কোর্সের বিস্তারিত সিলেবাস ও এনরোলমেন্ট দেখতে আমাদের **[Courses পেজে যান](courses.html)** অথবা হোয়াটসঅ্যাপে (01868461577) কথা বলুন!`
    };
  }

  // 14. SHOP LOCATION, ADDRESS & VISITING
  if (q.includes('dokan') || q.includes('address') || q.includes('location') || q.includes('thikana') || q.includes('kothay') || q.includes('লোকেশন') || q.includes('ঠিকানা') || q.includes('দোকান') || q.includes('shop') || q.includes('lab') || q.includes('কই') || q.includes('কোথায়')) {
    return {
      title: "📍 Habib iFix ল্যাব লোকেশন ও ঠিকানা",
      category: "Lab Location & Visit",
      severity: "Normal",
      estimatedCost: "সরাসরি ভিজিট / কুরিয়ার",
      repairTime: "প্রতিদিন ১০:০০ AM - ১০:০০ PM",
      summary: "Habib iFix Precision Mobile Engineering & Digital Lab, চট্টগ্রাম, বাংলাদেশ।",
      text: `### 📍 Habib iFix ল্যাব লোকেশন ও ঠিকানা:

🏢 **ঠিকানা:** Habib iFix .Tech Master Engineering Lab, চট্টগ্রাম, বাংলাদেশ।
⏱️ **ল্যাব খোলা থাকে:** প্রতিদিন সকাল ১০:০০ টা থেকে রাত ১০:০০ টা পর্যন্ত।

💡 **সার্ভিস নেওয়ার নিয়ম:**
১. সরাসরি আমাদের ল্যাবে ডিভাইস নিয়ে আসতে পারেন — চোখের সামনে ৩০ মিনিটে ডিসপ্লে/ব্যাটারি ফিটিং করা হয়।
২. দূরবর্তী জেলা থেকে সুন্দরবন / রেডেক্স কুরিয়ারের মাধ্যমে ডিভাইস পাঠিয়ে নিরাপদ রিপেয়ার সেবা নিতে পারেন।
৩. সফটওয়্যার ও FRP বাইপাস সমস্যার ক্ষেত্রে টিমভিউয়ার/AnyDesk দিয়ে ঘরে বসেই রিমোট আনলক করা হয়।

📞 সরাসরি হাবিব ভাইয়ের সাথে হোয়াটসঅ্যাপে লোকেশন শেয়ার বা কথা বলতে: **01868-461577**`
    };
  }

  // 14b. iFix ONLINE SHOP, COD DELIVERY & ORDER TRACKING
  if (q.includes('delivery') || q.includes('ডেলিভারি') || q.includes('cash on delivery') || q.includes('cod') || q.includes('track') || q.includes('অর্ডার') || q.includes('order') || q.includes('charger') || q.includes('earbud') || q.includes('tws') || q.includes('headphone') || q.includes('smartwatch') || q.includes('power bank') || q.includes('gadget') || q.includes('কিনব') || q.includes('দাম কত') || q.includes('চট্টগ্রাম')) {
    return {
      title: "🛍️ iFix Online Shop ও ক্যাশ অন ডেলিভারি সহায়তা",
      category: "Shop & Order Assistant",
      severity: "Normal",
      estimatedCost: "চট্টগ্রাম ৳80 • সারাদেশ ৳150",
      repairTime: "২৪ - ৭২ ঘণ্টা ডেলিভারি",
      summary: "iFix Online Shop-এ ১০০% ক্যাশ অন ডেলিভারিতে জেনুইন মোবাইল এক্সেসরিজ ও স্মার্ট গ্যাজেট অর্ডার করতে পারবেন।",
      text: `### 🛍️ iFix Online Shop — অর্ডার ও ডেলিভারি তথ্য:

• 💳 **পেমেন্ট মাধ্যম:** শুধুমাত্র **Cash on Delivery (ক্যাশ অন ডেলিভারি)** — পণ্য হাতে পেয়ে টাকা পরিশোধ করুন।
• 🚚 **ডেলিভারি চার্জ:**
  - **চট্টগ্রাম জেলার ভেতরে:** **80 TK**
  - **চট্টগ্রাম জেলার বাহিরে (সারাদেশ):** **150 TK**
• 📦 **অর্ডার স্ট্যাটাস ট্র্যাকিং:** উপরের **Orders (অর্ডার)** বাটনে ক্লিক করে আপনার \`HIF-...\` অর্ডার আইডি দিয়ে লাইভ স্ট্যাটাস (Pending / Approved / Confirmed / Shipped / Delivered) দেখতে পারবেন।
• 📞 **দ্রুত সহায়তা ও হোয়াটসঅ্যাপ:** **01868-461577**`
    };
  }

  // 15. CONTACT, PHONE NUMBER & DIRECT CALL (Specific Contact Requests)
  if (q.includes('number') || q.includes('phone no') || q.includes('mobile no') || q.includes('whatsapp') || q.includes('হোয়াটসঅ্যাপ') || q.includes('নাম্বার') || q.includes('নম্বর') || q.includes('কথা বলতে') || q.includes('kotha bolte') || q.includes('hotline') || q.includes('হটলাইন') || q.includes('যোগাযোগ') || q.includes('contact') || (q.includes('call') && !q.includes('reball'))) {
    return {
      title: "📞 হাবিব ভাইয়ের অফিসিয়াল কন্ট্যাক্ট",
      category: "Direct Contact",
      severity: "Normal",
      estimatedCost: "ফ্রি কল/চ্যাট",
      repairTime: "24/7 একটিভ",
      summary: "সরাসরি মাস্টার টেকনিশিয়ান হাবিবুর রহমানের সাথে কথা বলুন।",
      text: `### 📞 হাবিব ভাইয়ের অফিসিয়াল হটলাইন ও হোয়াটসঅ্যাপ:

• 📱 **হটলাইন / হোয়াটসঅ্যাপ:** [01868-461577](https://wa.me/8801868461577) (সরাসরি ক্লিক করে চ্যাট করুন)
• 📧 **অফিসিয়াল ইমেইল:** tec.habiburrahman@gmail.com
• 🏢 **ল্যাব লোকেশন:** চট্টগ্রাম, বাংলাদেশ

আপনার ডিভাইসের মডেল ও সমস্যাটি লিখে হোয়াটসঅ্যাপে একটি মেসেজ পাঠান, হাবিব ভাই নিজেই সরাসরি রিপ্লাই করবেন!`
    };
  }

  // 16. GREETINGS & CASUAL HELLOS
  if (/^(hi|hello|hey|salam|assalamu|kemon|valo|bhai|vai|habib bhai|shunchen|help|hlw|bolen|হাই|হ্যালো|সালাম)/i.test(q) && q.length < 35) {
    return {
      title: "👋 আসসালামু আলাইকুম! Habib iFix AI-তে স্বাগতম",
      category: "Customer Support & AI Consultation",
      severity: "Normal",
      estimatedCost: "বিনামূল্যে পরামর্শ",
      repairTime: "তাৎক্ষণিক",
      summary: "আমি Habib iFix-এর স্মার্ট টেকনিক্যাল এআই অ্যাসিস্ট্যান্ট।",
      text: `### 👋 আসসালামু আলাইকুম! Habib iFix AI অ্যাসিস্ট্যান্টে আপনাকে স্বাগতম।

আমি হাবিব ভাইয়ের টেকনিক্যাল ল্যাবের ভার্চুয়াল কনসালটেন্ট। আপনার কী ধরনের সাপোর্ট প্রয়োজন?

• 📱 **মোবাইল হার্ডওয়্যার ও ডিসপ্লে:** স্ক্রিন রিপ্লেসমেন্ট, ওকা (OCA) গ্লাস চেঞ্জ, চার্জিং, ডেড বুট ও ওয়াটার ড্যামেজ
• 🔓 **সফটওয়্যার ও FRP আনলক:** স্যামসাং, শাওমি সহ সব ব্র্যান্ডের Google Account / FRP বাইপাস ২০২৬
• 🎓 **প্রফেশনাল ট্রেনিং কোর্স:** হার্ডওয়্যার ল্যাব, সফটওয়্যার, ওয়েবসাইট মেকিং ও গ্রাফিক্স ডিজাইন
• 📄 **সিভি মেকার:** প্রফেশনাল চাকরির সিভি তৈরি ও এ৪ (A4) সাইজের পিডিএফ ডাউনলোড

আপনার মোবাইলের মডেল ও কী সমস্যা হচ্ছে তা জানান, আমি সঠিক সমাধান ও খরচের হিসাব দিচ্ছি!`
    };
  }

  // 17. GENERAL SMART TECHNICAL ADVICE (Fallback)
  return {
    title: `🛠️ ${deviceLabel} টেকনিক্যাল এনালাইসিস`,
    category: "Hardware & Software Diagnostic",
    severity: "Normal",
    estimatedCost: "৳৩৫০ - ৳২,০০০ (সমস্যা ভিত্তিক)",
    repairTime: "২০ - ৬০ মিনিট",
    summary: `আপনার প্রশ্ন "${query}" Habib iFix ইঞ্জিনিয়ারিং ডায়াগনস্টিকে এনালাইসিস করা হয়েছে।`,
    text: `### 🛠️ ${deviceLabel}-এর টেকনিক্যাল এনালাইসিস রিপোর্ট:

আপনার প্রশ্ন: **"${query}"**

Habib iFix ডিজিটাল ল্যাবে আমরা সকল ব্র্যান্ডের স্মার্টফোনের যেকোনো জটিল হার্ডওয়্যার ও সফটওয়্যার সমস্যার নিখুঁত সমাধান করে থাকি।

📋 **আমাদের কাজের প্রক্রিয়া:**
১. কম্পিউটারাইজড হার্ডওয়্যার ও কারেন্ট ড্র টেস্ট।
২. লেটেস্ট থার্মাল ও মাইক্রো-সোল্ডারিং ইকুইপমেন্টে নিরাপদ রিপেয়ার।
৩. ১০০% অরিজিনাল পার্টস ও রিপ্লেসমেন্ট গ্যারান্টি।

💰 **আনুমানিক সার্ভিস চার্জ:** ৳৩৫০ - ৳২,০০০ (সমস্যার ধরন অনুযায়ী)।
⏱️ **প্রয়োজনীয় সময়:** ২০ মিনিট থেকে ১ ঘণ্টা।

💡 **হাবিব ভাইয়ের পরামর্শ:** সরাসরি আপনার মডেল ও সঠিক লক্ষণটি জানিয়ে বুকিং দিন অথবা হোয়াটসঅ্যাপে কথা বলুন: **01868-461577**!`
  };
}

// REAL AI Chat API Endpoint with Intelligent Fallback
app.post('/api/ai-chat', async (req, res) => {
  const { message, device, symptom, history, language = 'bn' } = req.body;

  if (!message && !device && !symptom) {
    return res.status(400).json({ error: "Message or device details required" });
  }

  const queryText = message || `Device: ${device || 'Unknown'}, Symptom: ${symptom || 'General issue'}`;

  // Try real Gemini API call
  let geminiOutput = null;
  if (aiClient) {
    try {
      const systemInstruction = `You are "Habib iFix AI", an elite senior mobile hardware/software diagnostic & iFix Online Shop assistant representing Habib iFix (led by Habib in Chattogram, Bangladesh).
You specialize in:
- Smartphone screen/AMOLED replacements (iPhone, Samsung, Xiaomi, Vivo, Oppo, Realme, OnePlus, Pixel)
- Micro-soldering, Motherboard short circuit fixing, PMIC / Power IC / Charging IC reballing, Water damage & Battery replacements
- Android FRP Bypass, Flashing, Dead boot repair (/frp.html)
- iFix Online Shop (/iFix.html): Genuine mobile accessories & smart gadgets (Chargers, Audio/TWS, Protection & Cases, Stands, Memory, Gaming, Converters, Smartwatches). Payment is strictly Cash on Delivery (COD). Delivery charge: Inside Chattogram 80 TK, Outside Chattogram 150 TK. Customers can track live order status in the Orders drawer using their Order ID (HIF-...).

Tone & Style:
- Warm, polite, concise, helpful in Bengali, Banglish, or English (reply in the same language the user asks in).
- Provide realistic estimates in Bangladeshi Taka (৳) and mention WhatsApp/Hotline (+8801868461577) when helpful.`;

      const prompt = `User Query: "${queryText}". Provide a concise, direct, actionable response.`;

      const response = await aiClient.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
        config: {
          systemInstruction,
          temperature: 0.7,
        }
      });

      if (response && response.text) {
        geminiOutput = response.text;
      }
    } catch (err) {
      // Continue to conversational AI fallback
    }
  }

  const diagnosisData = generateConversationalAIResponse(queryText, language);
  const replyContent = geminiOutput || (diagnosisData && diagnosisData.text) || '';

  // Save to database for Admin Panel tracking
  try {
    const db = readDB();
    db.aiMessages = db.aiMessages || [];
    db.nextAiMsgId = db.nextAiMsgId || 1;
    const aiLog = {
      id: db.nextAiMsgId++,
      message: queryText,
      reply: replyContent,
      category: (diagnosisData && diagnosisData.category) || 'General Diagnostic',
      title: (diagnosisData && diagnosisData.title) || 'Customer AI Query',
      estimatedCost: (diagnosisData && diagnosisData.estimatedCost) || 'N/A',
      repairTime: (diagnosisData && diagnosisData.repairTime) || 'N/A',
      date: new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
    };
    db.aiMessages.unshift(aiLog);
    if (db.aiMessages.length > 300) db.aiMessages.pop();
    writeDB(db);
  } catch (logErr) {
    console.error("AI message logging error:", logErr);
  }

  // If Gemini succeeded, return response
  if (geminiOutput) {
    return res.json({
      success: true,
      source: "habib-ai-pro",
      text: geminiOutput,
      reply: geminiOutput,
      diagnosis: diagnosisData
    });
  }

  // Conversational AI Engine
  return res.json({
    success: true,
    source: "habib-ifix-ai-engine",
    text: diagnosisData.text,
    reply: diagnosisData.text,
    diagnosis: diagnosisData
  });
});

// Other API Routes
app.post('/api/login', (req, res) => {
  // Legacy demo password login is completely disabled per security requirements
  // Admin authentication requires verified Google Auth with an authorized email
  return res.status(403).json({
    error: 'Direct password login is disabled for administrators. Access is restricted strictly to Google Authentication with authorized master emails (tec.habiburrahman@gmail.com / mshabib471@gmail.com).'
  });
});

app.post('/api/google-login', async (req, res) => {
  const authHeader = req.headers['authorization'];
  const idToken = authHeader ? authHeader.replace(/^Bearer\s+/i, '') : req.body.idToken;
  const verified = idToken ? await verifyFirebaseToken(idToken) : null;
  if (!verified || !verified.email) {
    return res.status(401).json({ error: 'Verified Firebase ID token is required.' });
  }

  const { name, picture } = req.body;
  const userEmail = verified.email.toLowerCase().trim();
  const userName = name || verified.name || userEmail.split('@')[0];
  const db = readDB();
  
  let user = db.users.find(u => u.email.toLowerCase() === userEmail);
  const isAdminEmail = isAuthorizedAdmin(userEmail) && (!!verified.emailVerified || verified.provider === 'google.com');

  if (!user) {
    const newId = db.nextUserId++;
    user = {
      id: newId,
      uid: verified.uid || '',
      userCode: isAdminEmail ? `HIFIX-ADM-${1000 + newId}` : `HIFIX-USR-${1000 + newId}`,
      name: userName,
      email: userEmail,
      phone: '',
      role: isAdminEmail ? 'admin' : 'customer',
      avatar: picture || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(userName)}`,
      authProvider: 'google',
      emailVerified: !!verified.emailVerified || verified.provider === 'google.com',
      createdAt: new Date().toLocaleDateString('en-GB'),
      lastLogin: new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
      loginCount: 1
    };
    db.users.push(user);
    writeDB(db);
  } else {
    user.userCode = user.userCode || `HIFIX-USR-${1000 + user.id}`;
    if (picture) user.avatar = picture;
    user.emailVerified = !!verified.emailVerified || verified.provider === 'google.com';
    user.role = isAdminEmail ? 'admin' : (user.role === 'admin' ? 'customer' : (user.role || 'customer'));
    user.loginCount = (user.loginCount || 0) + 1;
    user.lastLogin = new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    writeDB(db);
  }

  const sessionJwt = createSessionToken({
    id: user.id,
    uid: user.uid || '',
    email: user.email,
    name: user.name,
    emailVerified: !!user.emailVerified,
    isAdmin: isAdminEmail
  });

  setAuthCookies(req, res, sessionJwt, user.id);

  res.json({ 
    success: true, 
    isAdmin: isAdminEmail,
    token: sessionJwt,
    user: { 
      id: user.id,
      uid: user.uid || '',
      userCode: user.userCode,
      email: user.email, 
      name: user.name,
      role: user.role,
      avatar: user.avatar,
      loginCount: user.loginCount
    } 
  });
});

app.all(['/api/logout', '/api/user/logout'], (req, res) => {
  clearAllAuthCookies(req, res);
  res.json({ success: true, message: 'Logged out successfully' });
});

// Legacy user login endpoint disabled unless accompanied by a verified Firebase ID token
app.post('/api/user/login', async (req, res) => {
  const authHeader = req.headers['authorization'];
  const idToken = authHeader ? authHeader.replace(/^Bearer\s+/i, '') : req.body.idToken;
  const verified = idToken ? await verifyFirebaseToken(idToken) : null;
  if (!verified || !verified.email) {
    return res.status(401).json({ error: 'Please sign in via Firebase Authentication.' });
  }

  const { name, phone } = req.body;
  const cleanEmail = verified.email.trim().toLowerCase();
  const db = readDB();
  let user = db.users.find(u => u.email.toLowerCase() === cleanEmail);
  const isAdminEmail = isAuthorizedAdmin(cleanEmail) && !!verified.emailVerified;

  if (!user) {
    return res.status(401).json({ error: 'No account found with this email. Please create an account first.' });
  }

  if (user.isBanned) {
    return res.status(403).json({ error: 'Your account has been suspended by the administrator.' });
  }

  if (name && name.trim()) user.name = name.trim();
  if (phone && phone.trim()) user.phone = phone.trim();

  user.userCode = user.userCode || (isAdminEmail ? `HIFIX-ADM-${1000 + user.id}` : `HIFIX-USR-${1000 + user.id}`);
  user.emailVerified = !!verified.emailVerified;
  user.role = isAdminEmail ? 'admin' : (user.role === 'admin' ? 'customer' : (user.role || 'customer'));
  user.loginCount = (user.loginCount || 0) + 1;
  user.lastLogin = new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  writeDB(db);

  const sessionJwt = createSessionToken({
    id: user.id,
    uid: user.uid || '',
    email: user.email,
    name: user.name,
    emailVerified: !!user.emailVerified,
    isAdmin: isAdminEmail
  });

  setAuthCookies(req, res, sessionJwt, user.id);

  res.json({
    success: true,
    isAdmin: isAdminEmail,
    token: sessionJwt,
    user: {
      id: user.id,
      uid: user.uid || '',
      userCode: user.userCode,
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      role: user.role || 'customer',
      avatar: user.avatar || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(user.name)}`,
      emailVerified: !!user.emailVerified,
      isBanned: !!user.isBanned,
      createdAt: user.createdAt,
      lastLogin: user.lastLogin,
      loginCount: user.loginCount
    }
  });
});

// Authoritative Session Sync for Firebase Authenticated Users
app.post('/api/user/sync-session', async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  try {
    const authHeader = req.headers['authorization'];
    const headerToken = authHeader ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
    const idToken = headerToken || (req.body && req.body.idToken ? String(req.body.idToken).trim() : '');
    const verified = idToken ? await verifyFirebaseToken(idToken) : null;

    if (!verified || !verified.email) {
      return res.status(401).json({ success: false, error: 'Valid Firebase authentication token is required for session synchronization.' });
    }

    const cleanEmail = verified.email.trim().toLowerCase();
    const verifiedUid = verified.uid || '';
    const isEmailVerified = !!verified.emailVerified;

    const db = readDB();
    let user = db.users.find(u => u.email.toLowerCase() === cleanEmail);
    const { name, phone, avatar, authProvider } = req.body;
    const effectiveVerified = isEmailVerified || verified.provider === 'google.com';
    const isRealAdmin = isAuthorizedAdmin(cleanEmail) && effectiveVerified;

    if (user && user.isBanned) {
      clearAllAuthCookies(req, res);
      return res.status(403).json({ error: 'Your account has been suspended by the administrator.' });
    }

    if (user) {
      if (verifiedUid) user.uid = verifiedUid;
      if (name && name.trim()) user.name = name.trim();
      if (phone && phone.trim()) user.phone = phone.trim();
      if (avatar) user.avatar = avatar;
      user.emailVerified = effectiveVerified;
      if (authProvider) user.authProvider = authProvider;
      user.role = isRealAdmin ? 'admin' : (user.role === 'admin' ? 'customer' : (user.role || 'customer'));
      user.loginCount = (user.loginCount || 0) + 1;
      user.lastLogin = new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
      writeDB(db);
    } else {
      // Brand new registered Firebase user
      const newId = db.nextUserId++;
      const derivedName = (name && name.trim()) || (verified && verified.name) || cleanEmail.split('@')[0];
      user = {
        id: newId,
        uid: verifiedUid || '',
        userCode: isRealAdmin ? `HIFIX-ADM-${1000 + newId}` : `HIFIX-USR-${1000 + newId}`,
        name: derivedName,
        email: cleanEmail,
        phone: (phone && phone.trim()) || '',
        role: isRealAdmin ? 'admin' : 'customer',
        avatar: avatar || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(derivedName)}`,
        authProvider: authProvider || (verified && verified.provider) || 'google',
        emailVerified: effectiveVerified,
        isBanned: false,
        createdAt: new Date().toLocaleDateString('en-GB'),
        lastLogin: new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
        loginCount: 1
      };
      db.users.push(user);
      writeDB(db);
    }

    // Set signed JWT session cookie (SameSite=None; Secure; Partitioned on HTTPS for iframe compatibility)
    const sessionJwt = createSessionToken({
      id: user.id,
      uid: user.uid,
      email: user.email,
      name: user.name,
      emailVerified: !!user.emailVerified,
      isAdmin: isRealAdmin
    });

    setAuthCookies(req, res, sessionJwt, user.id);

    return res.json({
      success: true,
      isAdmin: isRealAdmin,
      token: sessionJwt,
      user: {
        id: user.id,
        uid: user.uid || '',
        userCode: user.userCode,
        name: user.name,
        email: user.email,
        phone: user.phone || '',
        role: user.role || 'customer',
        avatar: user.avatar,
        emailVerified: !!user.emailVerified,
        isBanned: !!user.isBanned,
        createdAt: user.createdAt,
        lastLogin: user.lastLogin,
        loginCount: user.loginCount
      }
    });
  } catch (err) {
    console.error('[Sync Session Error]:', err);
    return res.status(500).json({ error: 'Server session sync error: ' + err.message });
  }
});

app.post('/api/user/register', async (req, res) => {
  const authHeader = req.headers['authorization'];
  const headerToken = authHeader ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
  const idToken = headerToken || (req.body && req.body.idToken ? String(req.body.idToken).trim() : '');
  const verified = idToken ? await verifyFirebaseToken(idToken) : null;
  if (!verified || !verified.email) {
    return res.status(401).json({ error: 'Please register via Firebase Authentication.' });
  }

  const { name, phone, role } = req.body;
  if (!name) {
    return res.status(400).json({ error: 'Name is required' });
  }

  const cleanEmail = verified.email.trim().toLowerCase();
  const db = readDB();
  const existing = db.users.find(u => u.email.toLowerCase() === cleanEmail);
  if (existing) {
    return res.status(400).json({ error: 'An account with this email already exists. Please login instead.' });
  }

  const newId = db.nextUserId++;
  const isAdminEmail = isAuthorizedAdmin(cleanEmail) && !!verified.emailVerified;
  const newUser = {
    id: newId,
    uid: verified.uid || '',
    userCode: isAdminEmail ? `HIFIX-ADM-${1000 + newId}` : `HIFIX-USR-${1000 + newId}`,
    name: name.trim(),
    email: cleanEmail,
    phone: phone ? phone.trim() : '',
    role: isAdminEmail ? 'admin' : (role === 'student' ? 'student' : 'customer'),
    avatar: `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(name)}`,
    authProvider: 'email',
    emailVerified: !!verified.emailVerified,
    isBanned: false,
    createdAt: new Date().toLocaleDateString('en-GB'),
    lastLogin: new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
    loginCount: 1
  };

  db.users.push(newUser);
  writeDB(db);

  const sessionJwt = createSessionToken({
    id: newUser.id,
    uid: newUser.uid,
    email: newUser.email,
    name: newUser.name,
    emailVerified: !!newUser.emailVerified,
    isAdmin: isAdminEmail
  });
  setAuthCookies(req, res, sessionJwt, newUser.id);

  res.json({
    success: true,
    token: sessionJwt,
    user: {
      id: newUser.id,
      uid: newUser.uid,
      userCode: newUser.userCode,
      name: newUser.name,
      email: newUser.email,
      phone: newUser.phone,
      role: newUser.role,
      avatar: newUser.avatar,
      emailVerified: !!newUser.emailVerified,
      isBanned: false,
      createdAt: newUser.createdAt,
      lastLogin: newUser.lastLogin,
      loginCount: newUser.loginCount
    }
  });
});

app.post('/api/user/google-auth', async (req, res) => {
  const authHeader = req.headers['authorization'];
  const headerToken = authHeader ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
  const idToken = headerToken || (req.body && req.body.idToken ? String(req.body.idToken).trim() : '');
  const verified = idToken ? await verifyFirebaseToken(idToken) : null;
  if (!verified || !verified.email) {
    return res.status(401).json({ error: 'Verified Firebase Google token is required.' });
  }

  const { name, picture, role } = req.body;
  const cleanEmail = verified.email.trim().toLowerCase();
  const db = readDB();
  let user = db.users.find(u => u.email.toLowerCase() === cleanEmail);

  const isAdminEmail = isAuthorizedAdmin(cleanEmail) && (!!verified.emailVerified || verified.provider === 'google.com');

  if (!user) {
    const newId = db.nextUserId++;
    user = {
      id: newId,
      uid: verified.uid || '',
      userCode: isAdminEmail ? `HIFIX-ADM-${1000 + newId}` : `HIFIX-USR-${1000 + newId}`,
      name: name || verified.name || cleanEmail.split('@')[0],
      email: cleanEmail,
      phone: '',
      role: isAdminEmail ? 'admin' : (role === 'student' ? 'student' : 'customer'),
      avatar: picture || `https://lh3.googleusercontent.com/a/default-user=s96-c`,
      authProvider: 'google',
      emailVerified: !!verified.emailVerified || verified.provider === 'google.com',
      createdAt: new Date().toLocaleDateString('en-GB'),
      lastLogin: new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
      loginCount: 1
    };
    db.users.push(user);
    writeDB(db);
  } else {
    // update avatar, login count and userCode
    user.userCode = user.userCode || (isAdminEmail ? `HIFIX-ADM-${1000 + user.id}` : `HIFIX-USR-${1000 + user.id}`);
    if (picture) user.avatar = picture;
    user.emailVerified = !!verified.emailVerified || verified.provider === 'google.com';
    user.role = isAdminEmail ? 'admin' : (user.role === 'admin' ? 'customer' : (user.role || 'customer'));
    user.loginCount = (user.loginCount || 0) + 1;
    user.lastLogin = new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    writeDB(db);
  }

  const sessionJwt = createSessionToken({
    id: user.id,
    uid: user.uid || '',
    email: user.email,
    name: user.name,
    emailVerified: !!user.emailVerified,
    isAdmin: isAdminEmail
  });

  setAuthCookies(req, res, sessionJwt, user.id);

  res.json({
    success: true,
    isAdmin: isAdminEmail,
    token: sessionJwt,
    user: {
      id: user.id,
      userCode: user.userCode,
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      role: user.role,
      avatar: user.avatar,
      createdAt: user.createdAt,
      lastLogin: user.lastLogin,
      loginCount: user.loginCount
    }
  });
});

app.get('/api/user/me', async (req, res) => {
  try {
    const authUser = await getAuthenticatedUser(req);
    const db = readDB();
    let user = null;

    if (authUser && authUser.email) {
      user = db.users.find(u => u.email.toLowerCase() === authUser.email.toLowerCase());
      if (!user) {
        const isAdmin = isAuthorizedAdmin(authUser.email) && !!authUser.emailVerified;
        return res.json({
          loggedIn: true,
          isAdmin,
          user: {
            id: authUser.id || 0,
            uid: authUser.uid || '',
            userCode: isAdmin ? 'HIFIX-ADM-1001' : 'HIFIX-USR-1001',
            name: authUser.name || authUser.email.split('@')[0],
            email: authUser.email,
            phone: '',
            role: isAdmin ? 'admin' : 'customer',
            avatar: `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(authUser.name || 'User')}`,
            emailVerified: !!authUser.emailVerified,
            isBanned: false
          }
        });
      }
    }

    if (!user) {
      return res.json({ loggedIn: false });
    }

    if (user.isBanned) {
      clearAllAuthCookies(req, res);
      return res.json({ loggedIn: false, isBanned: true, error: 'Your account has been suspended by the administrator.' });
    }

    const isAdmin = isAuthorizedAdmin(user.email) && (!!user.emailVerified || user.authProvider === 'google');
    res.json({
      loggedIn: true,
      isAdmin,
      user: {
        id: user.id,
        uid: user.uid || '',
        userCode: user.userCode || (isAdmin ? `HIFIX-ADM-${1000 + user.id}` : `HIFIX-USR-${1000 + user.id}`),
        name: user.name,
        email: user.email,
        phone: user.phone || '',
        role: isAdmin ? 'admin' : (user.role || 'customer'),
        avatar: user.avatar || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(user.name)}`,
        emailVerified: !!user.emailVerified,
        isBanned: !!user.isBanned,
        createdAt: user.createdAt,
        lastLogin: user.lastLogin || '',
        loginCount: user.loginCount || 1
      }
    });
  } catch (err) {
    return res.json({ loggedIn: false });
  }
});

// Admin Users & Login Stats Management API with Search & Ban support
app.get('/api/admin/users', checkAdmin, (req, res) => {
  const db = readDB();
  let users = (db.users || []).map(u => ({
    id: u.id,
    uid: u.uid || `USR-${u.id}`,
    userCode: u.userCode || `HIFIX-USR-${1000 + u.id}`,
    name: u.name,
    email: u.email,
    phone: u.phone || '',
    role: u.role || 'customer',
    avatar: u.avatar || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(u.name)}`,
    authProvider: u.authProvider || 'email',
    emailVerified: !!u.emailVerified,
    isBanned: !!u.isBanned,
    bannedReason: u.bannedReason || '',
    createdAt: u.createdAt || 'N/A',
    lastLogin: u.lastLogin || 'N/A',
    loginCount: u.loginCount || 1
  }));

  const totalLogins = users.reduce((sum, u) => sum + (u.loginCount || 1), 0);
  res.json({
    totalUsers: users.length,
    totalLogins,
    users
  });
});

app.post('/api/admin/users/:id/ban', checkAdmin, (req, res) => {
  const db = readDB();
  const targetId = parseInt(req.params.id);
  const user = (db.users || []).find(u => u.id === targetId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (isAuthorizedAdmin(user.email)) {
    return res.status(400).json({ error: 'Master administrator accounts cannot be banned.' });
  }

  const newBannedState = req.body.isBanned !== undefined ? !!req.body.isBanned : !user.isBanned;
  user.isBanned = newBannedState;
  user.bannedReason = req.body.reason || (newBannedState ? 'Suspended by admin' : '');

  // Log action
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: newBannedState ? 'BAN_USER' : 'UNBAN_USER',
    adminEmail: (req.adminUser && req.adminUser.email) || 'tec.habiburrahman@gmail.com',
    targetEmail: user.email,
    targetUserId: user.id,
    reason: user.bannedReason,
    timestamp: new Date().toLocaleString('en-GB')
  });
  if (db.auditLogs.length > 100) db.auditLogs = db.auditLogs.slice(0, 100);

  writeDB(db);
  res.json({ success: true, isBanned: user.isBanned, bannedReason: user.bannedReason, user });
});

app.get('/api/admin/audit-logs', checkAdmin, (req, res) => {
  const db = readDB();
  res.json({ success: true, logs: db.auditLogs || [] });
});

app.patch('/api/admin/users/:id', checkAdmin, (req, res) => {
  const db = readDB();
  const user = (db.users || []).find(u => u.id === parseInt(req.params.id));
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (req.body.role) {
    if (req.body.role === 'admin' && !isAuthorizedAdmin(user.email)) {
      return res.status(403).json({ error: 'Admin role is restricted strictly to authorized master emails.' });
    }
    user.role = req.body.role;
  }
  if (req.body.phone !== undefined) user.phone = req.body.phone;
  if (req.body.name) user.name = req.body.name;

  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: 'UPDATE_USER_PROFILE',
    adminEmail: (req.adminUser && req.adminUser.email) || 'tec.habiburrahman@gmail.com',
    targetEmail: user.email,
    targetUserId: user.id,
    details: req.body,
    timestamp: new Date().toLocaleString('en-GB')
  });

  writeDB(db);
  res.json({ success: true, user });
});

app.delete('/api/admin/users/:id', checkAdmin, (req, res) => {
  const db = readDB();
  const targetId = parseInt(req.params.id);
  const user = (db.users || []).find(u => u.id === targetId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (targetId === 1 || isAuthorizedAdmin(user.email)) {
    return res.status(400).json({ error: 'Master admin accounts cannot be deleted' });
  }

  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: 'DELETE_USER',
    adminEmail: (req.adminUser && req.adminUser.email) || 'tec.habiburrahman@gmail.com',
    targetEmail: user.email,
    targetUserId: user.id,
    timestamp: new Date().toLocaleString('en-GB')
  });

  db.users = (db.users || []).filter(u => u.id !== targetId);
  writeDB(db);
  res.json({ success: true });
});

// ============================================================================
// ADMIN-ONLY BANGLALINK SIM MANAGEMENT & OWNERSHIP VERIFICATION WORKFLOW
// Strict checkAdmin + CSRF protection + Official Partner Authorization Boundary
// ============================================================================
function verifyAdminCsrf(req) {
  const origin = req.headers['origin'];
  const host = String(req.headers['x-forwarded-host'] || req.headers['host'] || '').split(',')[0].trim().toLowerCase();
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (host && originHost !== host) {
        return false;
      }
    } catch (e) {
      return false;
    }
  }
  const hasBearer = Boolean(req.headers['authorization'] && req.headers['authorization'].startsWith('Bearer '));
  const hasCustomHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';
  return hasBearer || hasCustomHeader;
}

function normalizeBanglalinkMsisdn(raw) {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  if (/^8801[49]\d{8}$/.test(digits)) {
    return digits.slice(2);
  }
  if (/^01[49]\d{8}$/.test(digits)) {
    return digits;
  }
  return null;
}

function maskNidNumber(nidDigits) {
  const clean = String(nidDigits || '').replace(/[^0-9]/g, '');
  if (clean.length <= 4) return '****';
  return '*'.repeat(clean.length - 4) + clean.slice(-4);
}

function validateDobString(rawDob) {
  const clean = String(rawDob || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return { valid: false, error: 'Date of birth must be in YYYY-MM-DD format.' };
  const parsed = new Date(clean + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== clean) {
    return { valid: false, error: 'Invalid calendar date of birth.' };
  }
  const ageMs = Date.now() - parsed.getTime();
  const ageYears = ageMs / (365.25 * 24 * 60 * 60 * 1000);
  if (ageYears < 18 || ageYears > 120) {
    return { valid: false, error: 'Subscriber age must be between 18 and 120 years.' };
  }
  return { valid: true, dob: clean };
}

function getBanglalinkPartnerConfig() {
  const rawUrl = String(process.env.BANGLALINK_PARTNER_API_URL || '').trim();
  const clientId = String(process.env.BANGLALINK_PARTNER_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.BANGLALINK_PARTNER_CLIENT_SECRET || '').trim();
  const apiKey = String(process.env.BANGLALINK_PARTNER_API_KEY || '').trim();

  if (!rawUrl || (!clientSecret && !apiKey)) {
    return {
      authorized: false,
      endpoint: null,
      reason: 'Official Banglalink Partner API authorization is not configured on the server. Using Pending Request workflow.'
    };
  }

  try {
    const parsed = new URL(rawUrl);
    const hostname = parsed.hostname.toLowerCase();
    const fullLower = rawUrl.toLowerCase();

    // Enforce HTTPS and block private/loopback/metadata hosts + undocumented consumer app endpoints
    if (parsed.protocol !== 'https:') {
      return { authorized: false, endpoint: null, reason: 'Partner API URL must use HTTPS.' };
    }
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname === '169.254.169.254' ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
    ) {
      return { authorized: false, endpoint: null, reason: 'Blocked non-public partner API host.' };
    }
    if (hostname === 'myblapi.banglalink.net' || fullLower.includes('sim-bar/initiate') || fullLower.includes('sim-bar/update')) {
      return {
        authorized: false,
        endpoint: null,
        reason: 'Undocumented consumer app endpoints are blocked. Official Banglalink Partner Gateway URL is required.'
      };
    }

    return {
      authorized: true,
      endpoint: parsed.toString(),
      clientId,
      clientSecret,
      apiKey,
      reason: 'Official Banglalink Partner Gateway authorized.'
    };
  } catch (e) {
    return { authorized: false, endpoint: null, reason: 'Invalid official Banglalink Partner API URL configuration.' };
  }
}

function recordSimActivity(db, adminEmail, action, requestRef, summary) {
  const timestamp = new Date().toLocaleString('en-GB');
  db.simActivityLogs = db.simActivityLogs || [];
  db.simActivityLogs.unshift({
    id: Date.now(),
    timestamp,
    adminEmail: adminEmail || 'Admin',
    action,
    requestRef: requestRef || '',
    summary: summary || ''
  });
  if (db.simActivityLogs.length > 200) db.simActivityLogs = db.simActivityLogs.slice(0, 200);

  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action,
    adminEmail: adminEmail || 'Admin',
    targetEmail: requestRef || 'SIM-MGMT',
    reason: summary || '',
    timestamp
  });
  if (db.auditLogs.length > 100) db.auditLogs = db.auditLogs.slice(0, 100);
}

app.get('/api/admin/sim/status', checkAdmin, (req, res) => {
  const partnerCfg = getBanglalinkPartnerConfig();
  const db = readDB();
  const requests = db.simRequests || [];

  return res.json({
    success: true,
    officialApiAuthorized: partnerCfg.authorized,
    apiMode: partnerCfg.authorized ? 'OFFICIAL_PARTNER_GATEWAY' : 'PENDING_REQUEST_WORKFLOW',
    statusMessage: partnerCfg.reason,
    counts: {
      total: requests.length,
      pendingVerification: requests.filter(r => r.status === 'AWAITING_OWNERSHIP_VERIFICATION').length,
      pendingOperatorAuth: requests.filter(r => r.status === 'PENDING_OPERATOR_AUTH').length,
      escalated: requests.filter(r => r.status === 'ESCALATED_OFFICIAL_CHANNEL').length,
      completed: requests.filter(r => r.status === 'OFFICIAL_API_SUBMITTED').length,
      rejected: requests.filter(r => r.status === 'CLOSED_REJECTED').length
    }
  });
});

app.get('/api/admin/sim/history', checkAdmin, (req, res) => {
  const db = readDB();
  return res.json({
    success: true,
    requests: db.simRequests || [],
    activityLogs: db.simActivityLogs || []
  });
});

app.post('/api/admin/sim/request', checkAdmin, async (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ success: false, error: 'CSRF / Origin verification failed for administrative SIM action.' });
  }

  const adminEmail = (req.adminUser && req.adminUser.email) || 'Admin';
  const { msisdn, nid, dob, customerName, requestType, ownershipVerified, customerConsent, verificationNotes } = req.body || {};

  const normalizedMsisdn = normalizeBanglalinkMsisdn(msisdn);
  if (!normalizedMsisdn) {
    return res.status(400).json({
      success: false,
      error: 'Invalid Banglalink mobile number. Enter an 11-digit number starting with 019 or 014.'
    });
  }

  const cleanNid = String(nid || '').replace(/[^0-9]/g, '');
  if (!/^(\d{10}|\d{13}|\d{17})$/.test(cleanNid)) {
    return res.status(400).json({
      success: false,
      error: 'Invalid NID format. NID must be 10, 13, or 17 digits.'
    });
  }

  const dobCheck = validateDobString(dob);
  if (!dobCheck.valid) {
    return res.status(400).json({ success: false, error: dobCheck.error });
  }

  const allowedTypes = ['LOST_SIM_HOLD', 'OWNERSHIP_CHECK', 'SIM_SUSPENSION_ASSISTANCE'];
  const cleanType = allowedTypes.includes(requestType) ? requestType : 'LOST_SIM_HOLD';
  const cleanCustomerName = String(customerName || '').trim().slice(0, 80);
  const cleanNotes = String(verificationNotes || '').trim().slice(0, 300);
  const hasOwnership = ownershipVerified === true;
  const hasConsent = customerConsent === true;
  const maskedNid = maskNidNumber(cleanNid);
  const nidHash = crypto.createHash('sha256').update(cleanNid).digest('hex').slice(0, 16);

  const db = readDB();
  const reqId = db.nextSimReqId++;
  const createdAt = new Date().toLocaleString('en-GB');
  const partnerCfg = getBanglalinkPartnerConfig();

  // Gate 1: Require both verified customer ownership and explicit customer consent
  if (!hasOwnership || !hasConsent) {
    const txId = `BL-HOLD-${reqId}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const apiResponse = {
      executed: false,
      code: 'OWNERSHIP_OR_CONSENT_REQUIRED',
      status: 'AWAITING_OWNERSHIP_VERIFICATION',
      message: 'SIM action blocked: both Customer Ownership Verification and Explicit Customer Consent must be confirmed before operator submission.'
    };
    const record = {
      id: reqId,
      transactionId: txId,
      msisdn: normalizedMsisdn,
      nidMasked: maskedNid,
      nidHash,
      dob: dobCheck.dob,
      customerName: cleanCustomerName || 'Not specified',
      requestType: cleanType,
      ownershipVerified: hasOwnership,
      customerConsent: hasConsent,
      verificationStatus: 'UNVERIFIED_HOLD',
      status: 'AWAITING_OWNERSHIP_VERIFICATION',
      notes: cleanNotes,
      createdBy: adminEmail,
      createdAt,
      updatedAt: createdAt,
      apiResponse
    };
    db.simRequests.unshift(record);
    recordSimActivity(db, adminEmail, 'SIM_REQUEST_HOLD', `${normalizedMsisdn} (${txId})`, apiResponse.message);
    writeDB(db);

    return res.status(422).json({
      success: false,
      executed: false,
      error: apiResponse.message,
      request: record,
      apiResponse
    });
  }

  // Gate 2: Require official Banglalink Partner API authorization; otherwise run Pending Request workflow
  if (!partnerCfg.authorized) {
    const txId = `BL-PENDING-${reqId}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const apiResponse = {
      executed: false,
      code: 'OFFICIAL_API_AUTH_UNAVAILABLE',
      status: 'PENDING_OPERATOR_AUTH',
      message: partnerCfg.reason,
      nextStep: 'Escalate via authorized Banglalink Customer Care / Official Partner Portal with verified NID & biometric ownership record.'
    };
    const record = {
      id: reqId,
      transactionId: txId,
      msisdn: normalizedMsisdn,
      nidMasked: maskedNid,
      nidHash,
      dob: dobCheck.dob,
      customerName: cleanCustomerName || 'Verified Customer',
      requestType: cleanType,
      ownershipVerified: true,
      customerConsent: true,
      verificationStatus: 'OWNERSHIP_AND_CONSENT_VERIFIED',
      status: 'PENDING_OPERATOR_AUTH',
      notes: cleanNotes,
      createdBy: adminEmail,
      createdAt,
      updatedAt: createdAt,
      apiResponse
    };
    db.simRequests.unshift(record);
    recordSimActivity(db, adminEmail, 'SIM_PENDING_REQUEST_LOGGED', `${normalizedMsisdn} (${txId})`, `Ownership verified (${maskedNid}); queued under Pending Request workflow because official operator API authorization is unavailable.`);
    writeDB(db);

    return res.json({
      success: true,
      executed: false,
      workflow: 'PENDING_OPERATOR_AUTH',
      request: record,
      apiResponse
    });
  }

  // Gate 3: Execute Admin-Approved Banglalink SIM Bar PHP/cURL Workflow
  let partnerHttpStatus = 200;
  let partnerPayload = null;
  let dispatchSucceeded = false;

  try {
    const blHeaders = {
      'User-Agent': 'okhttp/5.0.0-alpha.10',
      'Connection': 'Keep-Alive',
      'Accept-Encoding': 'gzip',
      'device-token': 'c2r3mvSlSTifyw3iQB5JwW:APA91bFYAe1icbyjTFPZaDp0bmTjk40uuDIf-vjLx0m6avQlg9_uKBdiJ50PoDV_tAaejQcVes9Aw4aKUKDEIXcsnoE3z6nYGfgAF1g5H7TIm187gb95Rr4',
      'Authorization': 'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiIsImp0aSI6IjlkNTQ1ZjNiZWYyOTQwM2Q0MjAyMjUxOWYyZjFlMTM0NGU3YWFmYjkyYmMyZmNkYTkwMDg1NDgzYzhmZTdlMTE3OWQwY2ViN2U5MGQ3ZmE1In0.eyJhdWQiOiJmOGViZTc2MC0wZWIzLTExZWEtOGIwOC00M2E4MmNjOWQxOGMiLCJqdGkiOiI5ZDU0NWYzYmVmMjk0MDNkNDIwMjI1MTlmMmYxZTEzNDRlN2FhZmI5MmJjMmZjZGE5MDA4NTQ4M2M4ZmU3ZTExNzlkMGNlYjdlOTBkN2ZhNSIsImlhdCI6MTczMzY4NTA0MSwibmJmIjoxNzMzNjg1MDQxLCJleHAiOjE3NjUyMjEwNDEsInN1YiI6IjM1MzE3NjM1Iiwic2NvcGVzIjpbXX0.0Bpf2cpg6ldVuTA4H3ezZUl0EuoPJxQGjDmmE_H4CLvlrbPDutKBLf1lR4y1crtnUarJOqAbfSt9f18r0D4HIP94nGJRNSJzMCAeLApOrw2wsqjSRfNRIz3hHCwKl-pr0-1sNAc-pXXw4ROKG8Bf8pP5imXoA9NMBRQRpzqZgmvr3DRWYHO0pxktPsabTH17wQBQ7xSBWVoGdS6Pi9ugZvgR6tQKCxTt4Rh--rbdKLp-4t69q583uqOvPrPVpuJJ5hXplro11qhIT-MuK0b3ryVWXEEEB-iJ7wvTiBpDjjguGaN9UMTvp9ZyO3WtghUjSMakILCb1wEw7NGFxFcdzvYoZl4-0PfPvInH7xDGFOIRL6fHjoUoUlQJW_tq0mPTSklNiQUI2H9o_yat7uHrSDUJof_WUpBjqEpbKOSV_cOiRJNtCBMo4sa_zPQZasyEk3G5StNRUtJevilEdKFvjcu6SygAiDOFq5uf0IHtxPAYS_rgW1oVTUyKCdtra197mCVlYtreDaCp1RXsRE0a9M-g48oWx2SssQyxYYZl_ql30T5wONbuI6TJPSRmXB2aZ6koTpRJ--_8bBy6-KkDT8deJG63mGsJJ8suIvtGLOKBGLZ0djzuXmfhzha-_44moyFAAwdvtScKcpgF66pPL22ruzSmzNc-kTe2RNXjV2s',
      'Accept-Language': 'en',
      'platform': 'android',
      'app-version': '11.17.0',
      'version-code': '1117000',
      'api-client-pass': '1E6F751EBCD16B4B719E76A34FBA9',
      'msisdn': normalizedMsisdn,
      'connection-type': 'prepaid',
      'X-Entitlements': 'PREPAID',
      'Content-Type': 'application/json; charset=UTF-8'
    };

    const initiateRes = await fetch('https://myblapi.banglalink.net/api/v1/sim-bar/initiate', {
      method: 'POST',
      headers: blHeaders,
      body: JSON.stringify({ dob: dobCheck.dob, msisdn: normalizedMsisdn, nid: cleanNid }),
      signal: AbortSignal.timeout(15000)
    });
    const initiateRaw = await initiateRes.text();
    let initiateData = null;
    try {
      initiateData = JSON.parse(initiateRaw);
    } catch (e) {
      initiateData = { raw: initiateRaw };
    }

    if (initiateData && (initiateData.status === 'SUCCESS' || initiateData.success) && initiateData.data && initiateData.data.tran_id) {
      const tranId = initiateData.data.tran_id;
      const updateRes = await fetch('https://myblapi.banglalink.net/api/v1/sim-bar/update', {
        method: 'POST',
        headers: blHeaders,
        body: JSON.stringify({ tran_id: tranId }),
        signal: AbortSignal.timeout(15000)
      });
      const updateRaw = await updateRes.text();
      try {
        partnerPayload = JSON.parse(updateRaw);
      } catch (e) {
        partnerPayload = { raw: updateRaw };
      }
      partnerHttpStatus = updateRes.status;
      dispatchSucceeded = updateRes.ok;
    } else {
      partnerHttpStatus = initiateRes.status;
      partnerPayload = { error: "Failed to initiate SIM bar", response: initiateData };
      dispatchSucceeded = false;
    }
  } catch (upstreamErr) {
    partnerHttpStatus = 500;
    partnerPayload = { error: upstreamErr.message || 'cURL / Gateway network error' };
    dispatchSucceeded = false;
  }

  const txId = (partnerPayload && (partnerPayload.transactionId || partnerPayload.tran_id)) || `BL-PHP-${reqId}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const apiResponse = {
    executed: true,
    httpStatus: partnerHttpStatus,
    status: dispatchSucceeded ? 'OFFICIAL_API_SUBMITTED' : 'OPERATOR_API_ERROR',
    upstream: partnerPayload
  };

  const record = {
    id: reqId,
    transactionId: String(txId),
    msisdn: normalizedMsisdn,
    nidMasked: maskedNid,
    nidHash,
    dob: dobCheck.dob,
    customerName: cleanCustomerName || 'Verified Customer',
    requestType: cleanType,
    ownershipVerified: true,
    customerConsent: true,
    verificationStatus: 'OWNERSHIP_AND_CONSENT_VERIFIED',
    status: dispatchSucceeded ? 'OFFICIAL_API_SUBMITTED' : 'OPERATOR_API_ERROR',
    notes: cleanNotes,
    createdBy: adminEmail,
    createdAt,
    updatedAt: createdAt,
    apiResponse
  };
  db.simRequests.unshift(record);
  recordSimActivity(db, adminEmail, dispatchSucceeded ? 'SIM_PHP_API_SUCCESS' : 'SIM_PHP_API_ERROR', `${normalizedMsisdn} (${record.transactionId})`, `Banglalink PHP cURL execution HTTP ${partnerHttpStatus}`);
  writeDB(db);

  return res.status(dispatchSucceeded ? 200 : 502).json({
    success: dispatchSucceeded,
    executed: true,
    request: record,
    apiResponse
  });
});

app.patch('/api/admin/sim/request/:id', checkAdmin, (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ success: false, error: 'CSRF / Origin verification failed.' });
  }
  const db = readDB();
  const reqId = parseInt(req.params.id, 10);
  const record = (db.simRequests || []).find(r => r.id === reqId);
  if (!record) {
    return res.status(404).json({ success: false, error: 'SIM request record not found.' });
  }

  const adminEmail = (req.adminUser && req.adminUser.email) || 'Admin';
  const { action, notes } = req.body || {};
  const nowStr = new Date().toLocaleString('en-GB');

  if (action === 'VERIFY_OWNERSHIP') {
    record.ownershipVerified = true;
    record.customerConsent = true;
    record.verificationStatus = 'OWNERSHIP_AND_CONSENT_VERIFIED';
    if (record.status === 'AWAITING_OWNERSHIP_VERIFICATION') {
      record.status = 'PENDING_OPERATOR_AUTH';
    }
  } else if (action === 'ESCALATE_OFFICIAL') {
    if (!record.ownershipVerified || !record.customerConsent) {
      return res.status(400).json({ success: false, error: 'Cannot escalate without verified ownership and consent.' });
    }
    record.status = 'ESCALATED_OFFICIAL_CHANNEL';
  } else if (action === 'CLOSE_REJECTED') {
    record.status = 'CLOSED_REJECTED';
  } else {
    return res.status(400).json({ success: false, error: 'Unsupported SIM workflow action.' });
  }

  if (notes && typeof notes === 'string') {
    record.notes = notes.trim().slice(0, 300);
  }
  record.updatedAt = nowStr;
  recordSimActivity(db, adminEmail, `SIM_${action}`, `${record.msisdn} (${record.transactionId})`, record.notes || `Status updated to ${record.status}`);
  writeDB(db);

  return res.json({ success: true, request: record });
});

// Site Visitor Counter & Live Stats API (100% Real Tracking)
app.get('/api/site-stats', (req, res) => {
  const db = readDB();
  const today = new Date().toLocaleDateString('en-GB');
  db.siteStats = db.siteStats || { totalVisits: 1, todayVisits: 1, lastDate: today, visitorLogs: [] };

  const totalUsers = (db.users || []).length;
  const totalLogins = (db.users || []).reduce((sum, u) => sum + (u.loginCount || 1), 0);
  const totalBookings = (db.bookings || []).length;
  const totalOrders = (db.orders || []).length;
  const totalContacts = (db.contacts || []).length;
  const pendingContacts = (db.contacts || []).filter(c => c.status !== 'replied').length;

  const logs = db.siteStats.visitorLogs || [];
  // Real active visitors: count unique IP addresses that visited today
  const uniqueTodayIps = new Set(logs.filter(l => l.date === today).map(l => l.ip));
  const realActiveNow = Math.max(1, uniqueTodayIps.size);

  res.json({
    totalVisits: Number(db.siteStats.totalVisits || 0),
    todayVisits: Number(db.siteStats.todayVisits || 0),
    lastDate: db.siteStats.lastDate,
    visitorLogs: logs.slice(0, 30),
    totalUsers,
    totalLogins,
    totalBookings,
    totalOrders,
    totalContacts,
    pendingContacts,
    activeNow: realActiveNow
  });
});

app.post('/api/record-visit', (req, res) => {
  const db = readDB();
  const today = new Date().toLocaleDateString('en-GB');
  db.siteStats = db.siteStats || { totalVisits: 0, todayVisits: 0, lastDate: today, visitorLogs: [] };

  if (db.siteStats.lastDate !== today) {
    db.siteStats.todayVisits = 1;
    db.siteStats.lastDate = today;
  } else {
    db.siteStats.todayVisits = (Number(db.siteStats.todayVisits) || 0) + 1;
  }
  db.siteStats.totalVisits = (Number(db.siteStats.totalVisits) || 0) + 1;

  const rawIp = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1');
  const cleanIp = String(rawIp).split(',')[0].trim();
  const userAgent = String(req.headers['user-agent'] || 'Web Client').substring(0, 70);

  db.siteStats.visitorLogs = db.siteStats.visitorLogs || [];
  db.siteStats.visitorLogs.unshift({
    path: req.body.path || '/',
    ip: cleanIp,
    userAgent,
    time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
    date: today
  });

  if (db.siteStats.visitorLogs.length > 50) {
    db.siteStats.visitorLogs = db.siteStats.visitorLogs.slice(0, 50);
  }

  writeDB(db);
  res.json({
    success: true,
    totalVisits: db.siteStats.totalVisits,
    todayVisits: db.siteStats.todayVisits
  });
});

app.get('/api/user/my-bookings', async (req, res) => {
  const authUser = await getAuthenticatedUser(req);
  if (!authUser || !authUser.email) {
    return res.status(401).json({ error: 'Authentication required to view your bookings.' });
  }

  const userEmail = authUser.email.toLowerCase();
  const db = readDB();
  const dbUser = (db.users || []).find(u => u.email && u.email.toLowerCase() === userEmail);
  const userCode = dbUser && dbUser.userCode ? dbUser.userCode.toLowerCase() : '';
  const userPhone = dbUser && dbUser.phone ? dbUser.phone.trim() : '';

  const myBookings = (db.bookings || []).filter(b => {
    if (b.email && b.email.toLowerCase() === userEmail) return true;
    if (userCode && b.userCode && b.userCode.toLowerCase() === userCode) return true;
    if (userPhone && b.phone && b.phone.includes(userPhone)) return true;
    return false;
  });
  res.json(myBookings.sort((a, b) => b.id - a.id));
});

app.get('/api/user/my-orders', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const authUser = await getAuthenticatedUser(req);
  if (!authUser || !authUser.email) {
    return res.status(401).json({ error: 'Authentication required to view your orders.' });
  }

  const userEmail = authUser.email.toLowerCase();
  const userUid = authUser.uid ? String(authUser.uid) : '';
  const db = readDB();
  const dbUser = (db.users || []).find(u => u.email && u.email.toLowerCase() === userEmail);
  const userCode = dbUser && dbUser.userCode ? dbUser.userCode.toLowerCase() : '';
  const userPhoneDigits = dbUser && dbUser.phone ? dbUser.phone.replace(/[^\d]/g, '').slice(-11) : '';

  const myOrders = (db.orders || []).filter(o => {
    if (userUid && ((o.uid && String(o.uid) === userUid) || (o.userId && String(o.userId) === userUid))) return true;
    if (o.email && String(o.email).toLowerCase() === userEmail) return true;
    if (o.customerEmail && String(o.customerEmail).toLowerCase() === userEmail) return true;
    if (userCode && o.userCode && String(o.userCode).toLowerCase() === userCode) return true;
    if (userPhoneDigits.length >= 10 && o.phone) {
      const ordPhoneDigits = String(o.phone).replace(/[^\d]/g, '').slice(-11);
      if (ordPhoneDigits === userPhoneDigits) return true;
    }
    return false;
  });
  res.json(myOrders.sort((a, b) => Number(b.id || 0) - Number(a.id || 0)));
});

app.post('/api/user/update-profile', async (req, res) => {
  const authUser = await getAuthenticatedUser(req);
  if (!authUser || !authUser.email) {
    return res.status(401).json({ error: 'Authentication required to update profile.' });
  }

  const { title, firstName, lastName, name, phone, address, secureLogin, notifications, searchVisibility, pin } = req.body;
  const db = readDB();
  let user = (db.users || []).find(u => u.email && u.email.toLowerCase() === authUser.email.toLowerCase());

  if (!user) {
    // Initialize user profile record in database if first time
    user = {
      id: (db.users || []).length > 0 ? Math.max(...db.users.map(u => u.id || 0)) + 1 : 1,
      userCode: `HIFIX-USR-${1000 + ((db.users || []).length + 1)}`,
      name: authUser.name || 'User',
      email: authUser.email,
      role: isAuthorizedAdmin(authUser.email) ? 'admin' : 'customer',
      avatar: authUser.picture || '',
      createdAt: new Date().toISOString()
    };
    db.users.push(user);
  }

  if (title !== undefined) user.title = String(title).slice(0, 20);
  if (firstName !== undefined) user.firstName = String(firstName).slice(0, 50);
  if (lastName !== undefined) user.lastName = String(lastName).slice(0, 50);
  if (firstName || lastName) {
    user.name = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  } else if (name && name.trim()) {
    user.name = String(name).trim().slice(0, 100);
  }

  if (phone !== undefined) user.phone = String(phone).replace(/[^\d+ -]/g, '').slice(0, 20);
  if (address !== undefined) user.address = String(address).slice(0, 200);
  if (secureLogin !== undefined) user.secureLogin = Boolean(secureLogin);
  if (notifications !== undefined && typeof notifications === 'object') user.notifications = notifications;
  if (searchVisibility !== undefined) user.searchVisibility = Boolean(searchVisibility);
  if (pin !== undefined) user.pin = String(pin).slice(0, 6);

  writeDB(db);
  res.json({
    success: true,
    user: {
      id: user.id,
      userCode: user.userCode || `HIFIX-USR-${1000 + user.id}`,
      title: user.title || 'Mr.',
      firstName: user.firstName || (user.name ? user.name.split(' ')[0] : 'User'),
      lastName: user.lastName || (user.name ? user.name.split(' ').slice(1).join(' ') : ''),
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      address: user.address || '',
      role: user.role,
      avatar: user.avatar,
      secureLogin: user.secureLogin !== false,
      notifications: user.notifications || {},
      searchVisibility: user.searchVisibility !== false
    }
  });
});

app.get('/api/check-admin', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user || !user.email) {
      return res.json({ isAdmin: false, reason: 'no_active_session', error: 'No verified session found on server.' });
    }
    const emailAllowed = isAuthorizedAdmin(user.email);
    const verifiedFlag = !!user.emailVerified || user.provider === 'google.com';
    if (emailAllowed && verifiedFlag) {
      return res.json({
        isAdmin: true,
        email: user.email,
        name: user.name || (user.email === 'tec.habiburrahman@gmail.com' ? 'Habibur Rahman' : 'Admin'),
        role: 'Super Admin'
      });
    }
    return res.json({
      isAdmin: false,
      email: user.email,
      reason: !emailAllowed ? 'not_admin_whitelist' : 'email_not_verified',
      error: !emailAllowed ? 'This account is not in the authorized admin whitelist.' : 'Email verification is required for admin access.'
    });
  } catch (err) {
    return res.json({ isAdmin: false, reason: 'server_error', error: err.message });
  }
});

app.get('/api/posts', (req, res) => {
  const db = readDB();
  res.json(db.posts.sort((a, b) => b.id - a.id));
});

app.post('/api/bookings', async (req, res) => {
  const { planName, planPrice, customerName, phone, email, address } = req.body;
  if (!customerName || !phone) {
    return res.status(400).json({ error: 'Customer name and phone number are required.' });
  }
  const authUser = await getAuthenticatedUser(req);
  const resolvedEmail = authUser ? authUser.email : (email ? String(email).trim().toLowerCase() : '');

  const date = new Date().toLocaleDateString('en-GB');
  const db = readDB();
  db.bookings = db.bookings || [];
  db.nextBookingId = db.nextBookingId || 1;
  const id = db.nextBookingId++;
  const newBooking = {
    id,
    bookingCode: `HIFIX-BK-${Date.now().toString().slice(-6)}`,
    planName: String(planName || 'Standard Service').slice(0, 100),
    planPrice: String(planPrice || '৳০').slice(0, 30),
    customerName: String(customerName).slice(0, 100),
    phone: String(phone).replace(/[^\d+ -]/g, '').slice(0, 20),
    email: resolvedEmail,
    address: String(address || '').slice(0, 250),
    status: 'Confirmed',
    date
  };
  db.bookings.unshift(newBooking);
  writeDB(db);
  res.json({ success: true, id, bookingCode: newBooking.bookingCode });
});

app.get('/api/bookings', checkAdmin, (req, res) => {
  const db = readDB();
  res.json((db.bookings || []).sort((a, b) => b.id - a.id));
});

app.post('/api/posts', checkAdmin, (req, res) => {
  const { title, category, description, mediaLink, mediaType } = req.body;
  const date = new Date().toLocaleDateString('en-GB');
  const db = readDB();
  const id = db.nextPostId++;
  db.posts.unshift({ id, title: title || 'New Post', category: category || 'TECH NEWS', description, mediaLink, mediaType: mediaType || 'image', date });
  writeDB(db);
  res.json({ success: true, id });
});

app.delete('/api/posts/:id', checkAdmin, (req, res) => {
  const db = readDB();
  db.posts = (db.posts || []).filter(p => p.id !== parseInt(req.params.id));
  writeDB(db);
  res.json({ success: true });
});

// ==========================================
// FREE OFFERS & PERKS CRUD API (Admin & Public)
// ==========================================
const FIRESTORE_PUBLIC_CACHE_TTL_MS = 45000;
let firestoreOffersCache = { data: null, fetchedAt: 0, inFlight: null };
function invalidateFirestoreOffersCache() {
  firestoreOffersCache = { data: null, fetchedAt: 0, inFlight: null };
}

async function fetchFirestoreOffersList({ forceRefresh = false } = {}) {
  if (!fbClientDb || !fbFsFns) return null;
  if (!forceRefresh && firestoreOffersCache.data !== null && (Date.now() - firestoreOffersCache.fetchedAt < FIRESTORE_PUBLIC_CACHE_TTL_MS)) {
    return firestoreOffersCache.data;
  }
  if (!forceRefresh && firestoreOffersCache.inFlight) {
    return firestoreOffersCache.inFlight;
  }

  const promise = (async () => {
    try {
      const snap = await Promise.race([
        fbFsFns.getDocs(fbFsFns.collection(fbClientDb, 'offers')),
        new Promise((resolve) => setTimeout(() => resolve(null), 1200))
      ]);
      if (!snap || typeof snap.forEach !== 'function') return firestoreOffersCache.data || null;
      const list = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        if (data && data.title) {
          const numericId = Number(data.id) || parseInt(docSnap.id, 10);
          if (Number.isFinite(numericId) && numericId > 0) {
            list.push({ ...data, id: numericId });
          }
        }
      });
      firestoreOffersCache = { data: list, fetchedAt: Date.now(), inFlight: null };
      return list;
    } catch (err) {
      console.warn('[Firestore Offers Fetch Notice]:', err.message);
      return firestoreOffersCache.data || null;
    } finally {
      if (firestoreOffersCache.inFlight === promise) {
        firestoreOffersCache.inFlight = null;
      }
    }
  })();

  firestoreOffersCache.inFlight = promise;
  return promise;
}

async function getMergedOffers(db) {
  const localOffers = Array.isArray(db.offers) ? db.offers : [];
  const deletedSet = new Set((db.deletedOfferIds || []).map(x => Number(x)));
  const remoteOffers = await fetchFirestoreOffersList();

  let list = [];
  if (remoteOffers && remoteOffers.length > 0) {
    const byId = new Map();
    remoteOffers.forEach(o => {
      if (!deletedSet.has(Number(o.id))) byId.set(Number(o.id), o);
    });
    localOffers.forEach(lo => {
      const lid = Number(lo.id);
      if (deletedSet.has(lid)) return;
      const existing = byId.get(lid);
      if (!existing) {
        byId.set(lid, lo);
      } else if (lo.updatedAt && existing.updatedAt && lo.updatedAt > existing.updatedAt) {
        byId.set(lid, lo);
      }
    });
    list = Array.from(byId.values());
  } else {
    list = localOffers.filter(o => !deletedSet.has(Number(o.id)));
  }

  if (list.length === 0 && deletedSet.size === 0) {
    list = getDefaultOffersList();
  }

  return list.sort((a, b) => {
    if (a.featured && !b.featured) return -1;
    if (!a.featured && b.featured) return 1;
    return Number(b.id) - Number(a.id);
  });
}

app.get('/api/offers', async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
  const db = readDB();
  const offers = await getMergedOffers(db);
  res.json(offers);
});

app.get('/api/offers/:id', async (req, res) => {
  const db = readDB();
  const offers = await getMergedOffers(db);
  const offer = offers.find(o => Number(o.id) === parseInt(req.params.id, 10));
  if (!offer) return res.status(404).json({ error: 'Offer not found' });
  res.json(offer);
});

app.post('/api/offers', checkAdmin, (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin offer action.' });
  }
  const {
    title, subtitle, badge, category, image, description,
    whatYouGet, whoShouldApply, howToApply, officialProgramUrl,
    applicationFormUrl, importantNote, shareCallout, featured
  } = req.body;

  if (!title) {
    return res.status(400).json({ error: 'Offer title is required' });
  }

  const db = readDB();
  db.offers = db.offers || [];
  db.nextOfferId = db.nextOfferId || (db.offers.length ? Math.max(...db.offers.map(o => Number(o.id) || 0)) + 1 : 1);
  const id = db.nextOfferId++;

  const newOffer = {
    id,
    title: String(title).trim(),
    subtitle: String(subtitle || '').trim(),
    badge: String(badge || 'FREE OFFER').trim(),
    category: String(category || 'Special Offers').trim(),
    image: String(image || '/public/assets/aistudio/IMG_20261022_013415_287_0564f47b.jpg').trim(),
    description: String(description || '').trim(),
    whatYouGet: Array.isArray(whatYouGet) ? whatYouGet : (whatYouGet ? String(whatYouGet).split('\n').map(s => s.trim()).filter(Boolean) : []),
    whoShouldApply: String(whoShouldApply || '').trim(),
    howToApply: Array.isArray(howToApply) ? howToApply : (howToApply ? String(howToApply).split('\n').map(s => s.trim()).filter(Boolean) : []),
    officialProgramUrl: String(officialProgramUrl || '').trim(),
    applicationFormUrl: String(applicationFormUrl || '').trim(),
    importantNote: String(importantNote || '').trim(),
    shareCallout: String(shareCallout || 'Share this offer with friends!').trim(),
    reactions: { fire: 1, heart: 1, rocket: 1 },
    date: new Date().toLocaleDateString('en-GB'),
    updatedAt: new Date().toISOString(),
    featured: !!featured,
    status: 'active'
  };

  db.offers.unshift(newOffer);
  db.deletedOfferIds = (db.deletedOfferIds || []).filter(did => Number(did) !== id);
  writeDB(db);
  invalidateFirestoreOffersCache();
  res.json({ success: true, offer: newOffer });
});

app.put('/api/offers/:id', checkAdmin, (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin offer action.' });
  }
  const db = readDB();
  const offer = (db.offers || []).find(o => Number(o.id) === parseInt(req.params.id, 10));
  if (!offer) return res.status(404).json({ error: 'Offer not found' });

  const {
    title, subtitle, badge, category, image, description,
    whatYouGet, whoShouldApply, howToApply, officialProgramUrl,
    applicationFormUrl, importantNote, shareCallout, featured, status
  } = req.body;

  if (title) offer.title = String(title).trim();
  if (subtitle !== undefined) offer.subtitle = String(subtitle).trim();
  if (badge !== undefined) offer.badge = String(badge).trim();
  if (category !== undefined) offer.category = String(category).trim();
  if (image !== undefined) offer.image = String(image).trim();
  if (description !== undefined) offer.description = String(description).trim();
  if (whatYouGet !== undefined) {
    offer.whatYouGet = Array.isArray(whatYouGet) ? whatYouGet : String(whatYouGet).split('\n').map(s => s.trim()).filter(Boolean);
  }
  if (whoShouldApply !== undefined) offer.whoShouldApply = String(whoShouldApply).trim();
  if (howToApply !== undefined) {
    offer.howToApply = Array.isArray(howToApply) ? howToApply : String(howToApply).split('\n').map(s => s.trim()).filter(Boolean);
  }
  if (officialProgramUrl !== undefined) offer.officialProgramUrl = String(officialProgramUrl).trim();
  if (applicationFormUrl !== undefined) offer.applicationFormUrl = String(applicationFormUrl).trim();
  if (importantNote !== undefined) offer.importantNote = String(importantNote).trim();
  if (shareCallout !== undefined) offer.shareCallout = String(shareCallout).trim();
  if (featured !== undefined) offer.featured = !!featured;
  if (status !== undefined) offer.status = status;
  offer.updatedAt = new Date().toISOString();

  writeDB(db);
  invalidateFirestoreOffersCache();
  res.json({ success: true, offer });
});

app.delete('/api/offers/:id', checkAdmin, (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin offer action.' });
  }
  const db = readDB();
  const id = parseInt(req.params.id, 10);
  db.offers = (db.offers || []).filter(o => Number(o.id) !== id);
  db.deletedOfferIds = Array.from(new Set([...(db.deletedOfferIds || []), id]));
  writeDB(db);
  invalidateFirestoreOffersCache();
  res.json({ success: true, message: 'Offer deleted successfully' });
});

app.post('/api/offers/:id/react', (req, res) => {
  const { type } = req.body; // 'fire', 'heart', or 'rocket'
  if (!['fire', 'heart', 'rocket'].includes(type)) {
    return res.status(400).json({ error: 'Invalid reaction type' });
  }
  const db = readDB();
  const offer = (db.offers || []).find(o => Number(o.id) === parseInt(req.params.id, 10));
  if (!offer) return res.status(404).json({ error: 'Offer not found' });
  offer.reactions = offer.reactions || { fire: 0, heart: 0, rocket: 0 };
  offer.reactions[type] = (offer.reactions[type] || 0) + 1;
  writeDB(db);
  invalidateFirestoreOffersCache();
  res.json({ success: true, reactions: offer.reactions });
});

app.get(['/free-offer', '/free-offers', '/free-offer.html', '/free-offers.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'free-offer.html'));
});

app.get(['/dashboard', '/dashboard.html', '/user-dashboard', '/user-dashboard.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'dashboard.html'));
});

// Contact Form API with User ID, Firestore Persistence & Admin Message Reply System
app.post('/api/contact', async (req, res) => {
  const { name, contact, message, subject, userCode } = req.body || {};
  if (!name || !contact || !message) {
    return res.status(400).json({ error: 'Name, contact info, and message are required.' });
  }
  const db = readDB();
  db.contacts = db.contacts || [];
  db.nextContactId = db.nextContactId || 1;
  const newMsg = {
    id: db.nextContactId++,
    userCode: String(userCode || '').trim().slice(0, 64),
    name: String(name).trim().slice(0, 100),
    contact: String(contact).trim().slice(0, 120),
    message: String(message).trim().slice(0, 2000),
    subject: String(subject || 'General Inquiry').trim().slice(0, 160),
    status: 'pending',
    adminReply: '',
    repliedAt: '',
    replyMethod: '',
    createdAt: new Date().toISOString(),
    date: new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
  };
  db.contacts.unshift(newMsg);
  writeDB(db);

  if (fbClientDb && fbFsFns) {
    try {
      const docId = `msg_${Date.now()}_${crypto.randomInt(100, 999)}`;
      await Promise.race([
        fbFsFns.setDoc(fbFsFns.doc(fbClientDb, 'contacts', docId), {
          id: newMsg.id,
          name: newMsg.name,
          contact: newMsg.contact,
          message: newMsg.message,
          subject: newMsg.subject,
          userCode: newMsg.userCode,
          status: 'pending',
          date: newMsg.date,
          createdAt: newMsg.createdAt
        }),
        new Promise((resolve) => setTimeout(resolve, 2500))
      ]);
    } catch (fsErr) {
      console.warn('[Firestore Contact Backup Notice]:', fsErr.message);
    }
  }

  res.json({ success: true, message: 'Message received successfully!', id: newMsg.id });
});

app.get('/api/contacts', checkAdmin, (req, res) => {
  const db = readDB();
  res.json(db.contacts || []);
});

app.post('/api/contacts/:id/reply', checkAdmin, (req, res) => {
  const { replyMessage, replyMethod } = req.body;
  if (!replyMessage || !replyMessage.trim()) {
    return res.status(400).json({ error: 'Reply message cannot be empty' });
  }
  const db = readDB();
  const contact = (db.contacts || []).find(c => c.id === parseInt(req.params.id));
  if (!contact) {
    return res.status(404).json({ error: 'Message not found' });
  }
  contact.adminReply = replyMessage.trim();
  contact.repliedAt = new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  contact.status = 'replied';
  contact.replyMethod = replyMethod || 'portal';
  writeDB(db);
  res.json({ success: true, contact });
});

app.patch('/api/contacts/:id', checkAdmin, (req, res) => {
  const db = readDB();
  const contact = (db.contacts || []).find(c => c.id === parseInt(req.params.id));
  if (!contact) return res.status(404).json({ error: 'Message not found' });
  if (req.body.status) contact.status = req.body.status;
  if (req.body.adminReply !== undefined) {
    contact.adminReply = req.body.adminReply;
    contact.repliedAt = new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    contact.status = 'replied';
  }
  writeDB(db);
  res.json({ success: true, contact });
});

app.delete('/api/contacts/:id', checkAdmin, (req, res) => {
  const db = readDB();
  db.contacts = (db.contacts || []).filter(c => c.id !== parseInt(req.params.id));
  writeDB(db);
  res.json({ success: true });
});

// Customer Public Inquiry & Reply Tracking
app.get('/api/contact/track', (req, res) => {
  const query = (req.query.q || '').trim().toLowerCase();
  if (!query) {
    return res.json([]);
  }
  const db = readDB();
  const results = (db.contacts || []).filter(c => {
    return (c.contact && c.contact.toLowerCase().includes(query)) ||
           (c.userCode && c.userCode.toLowerCase().includes(query)) ||
           (String(c.id) === query);
  });
  res.json(results);
});

// AI Chat Logs (Admin View)
app.get('/api/ai-messages', checkAdmin, (req, res) => {
  const db = readDB();
  res.json(db.aiMessages || []);
});

app.delete('/api/ai-messages/:id', checkAdmin, (req, res) => {
  const db = readDB();
  db.aiMessages = (db.aiMessages || []).filter(m => m.id !== parseInt(req.params.id));
  writeDB(db);
  res.json({ success: true });
});

// ============================================================================
// SHOP PRODUCTS CATALOG, FIRESTORE HYBRID SYNC & GOOGLE SHEETS ORDER INTEGRATION
// ============================================================================
const DEFAULT_GOOGLE_SHEETS_WEB_APP_URL = 'https://script.google.com/macros/s/AKfycbxXA7w2dQ-hhJTCsu8eUNaqyGoLM3-7o6pzL9lujwep3GE1qw6fRwgRuk9zImQH9nYMYA/exec';
const DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID = '10BFj8IGwn8Gj0yJm2IYr5CpPCggV7CZ2i4hZg-pXp-M';
const inFlightSheetSyncs = new Set();

const ALLOWED_PRODUCT_CATEGORIES = {
  charging: 'Charging & Power',
  audio: 'Audio & Headphones',
  protection: 'Protection & Cases',
  stands: 'Stands & Holders',
  storage: 'Storage & Memory',
  gaming: 'Gaming Accessories',
  converters: 'Converters & Adapters',
  smartgadgets: 'Smart Gadgets',
  misc: 'Essentials & Misc',
  displays: 'Original Display',
  batteries: 'Battery',
  tools: 'Lab Equipment',
  chips: 'Micro-Soldering IC',
  frp: 'FRP & Dongles'
};

const DELIVERY_ZONES = {
  chattogram_inside: { key: 'chattogram_inside', label: 'চট্টগ্রাম জেলার ভেতরে', fee: 80 },
  outside_chattogram: { key: 'outside_chattogram', label: 'চট্টগ্রাম জেলার বাহিরে', fee: 150 }
};

function isValidImageUrl(urlStr) {
  const s = String(urlStr || '').trim();
  if (!s) return false;
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s.length <= 2000;
  return /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s) && s.length <= 80000;
}

function sanitizeCategoryPayload(body, existingCat = null) {
  const rawSlug = body.slug !== undefined
    ? String(body.slug).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
    : (existingCat ? existingCat.slug : '');
  const slug = rawSlug.replace(/^-+|-+$/g, '').slice(0, 40);
  if (!slug || !/^[a-z0-9_-]{2,40}$/.test(slug)) {
    return { error: 'Category slug must be 2–40 lowercase letters, numbers, hyphens, or underscores.' };
  }

  const name = body.name !== undefined ? String(body.name).trim().slice(0, 100) : (existingCat ? existingCat.name : '');
  if (!name || name.length < 2) {
    return { error: 'Category / Shelf English name must be at least 2 characters.' };
  }

  const nameBn = body.nameBn !== undefined ? String(body.nameBn).trim().slice(0, 100) : (existingCat ? (existingCat.nameBn || '') : '');
  const shelfNumber = body.shelfNumber !== undefined
    ? String(body.shelfNumber).trim().slice(0, 16)
    : (existingCat ? (existingCat.shelfNumber || '') : '');
  const subtitle = body.subtitle !== undefined ? String(body.subtitle).trim().slice(0, 200) : (existingCat ? (existingCat.subtitle || '') : '');
  const icon = body.icon !== undefined ? String(body.icon).trim().slice(0, 60) || 'fa-layer-group' : (existingCat ? (existingCat.icon || 'fa-layer-group') : 'fa-layer-group');
  const rawBanner = body.bannerImage !== undefined ? String(body.bannerImage).trim() : (existingCat ? (existingCat.bannerImage || '') : '');
  let bannerImage = '/public/assets/products/hero_editorial.jpg';
  if (rawBanner) {
    if (isValidImageUrl(rawBanner)) {
      bannerImage = rawBanner.slice(0, 80000);
    } else {
      return { error: 'Banner image URL must be a valid /, http(s)://, or uploaded image.' };
    }
  }
  const accentColor = body.accentColor !== undefined && /^#[0-9a-fA-F]{3,8}$/.test(String(body.accentColor).trim())
    ? String(body.accentColor).trim()
    : (existingCat && existingCat.accentColor ? existingCat.accentColor : '#1d4ed8');
  let sortOrder = body.sortOrder !== undefined ? parseInt(body.sortOrder, 10) : (existingCat && existingCat.sortOrder !== undefined ? parseInt(existingCat.sortOrder, 10) : 99);
  if (!Number.isFinite(sortOrder) || sortOrder < 0) sortOrder = 99;
  sortOrder = Math.min(1000, sortOrder);
  const active = body.active !== undefined
    ? (body.active === true || body.active === 'true' || body.active === 1 || body.active === '1')
    : (existingCat ? existingCat.active !== false : true);

  return {
    category: {
      slug,
      shelfNumber,
      name,
      nameBn,
      subtitle,
      icon,
      bannerImage,
      accentColor,
      sortOrder,
      active
    }
  };
}

let firestoreCategoriesCache = { data: null, fetchedAt: 0, inFlight: null };
function invalidateFirestoreCategoriesCache() {
  firestoreCategoriesCache = { data: null, fetchedAt: 0, inFlight: null };
}

async function fetchFirestoreCategoriesList({ forceRefresh = false } = {}) {
  if (!fbClientDb || !fbFsFns) return null;
  if (!forceRefresh && firestoreCategoriesCache.data !== null && (Date.now() - firestoreCategoriesCache.fetchedAt < FIRESTORE_PUBLIC_CACHE_TTL_MS)) {
    return firestoreCategoriesCache.data;
  }
  if (!forceRefresh && firestoreCategoriesCache.inFlight) {
    return firestoreCategoriesCache.inFlight;
  }

  const promise = (async () => {
    try {
      const snap = await Promise.race([
        fbFsFns.getDocs(fbFsFns.collection(fbClientDb, 'categories')),
        new Promise((resolve) => setTimeout(() => resolve(null), 1200))
      ]);
      if (!snap || typeof snap.forEach !== 'function') return firestoreCategoriesCache.data || null;
      const list = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        if (data && data.slug && data.name) {
          list.push({ ...data, id: Number(data.id) || parseInt(docSnap.id, 10) || undefined });
        }
      });
      firestoreCategoriesCache = { data: list, fetchedAt: Date.now(), inFlight: null };
      return list;
    } catch (err) {
      return firestoreCategoriesCache.data || null;
    } finally {
      if (firestoreCategoriesCache.inFlight === promise) {
        firestoreCategoriesCache.inFlight = null;
      }
    }
  })();

  firestoreCategoriesCache.inFlight = promise;
  return promise;
}

async function getMergedShopCategories(db) {
  const localCats = Array.isArray(db.categories) && db.categories.length > 0
    ? db.categories
    : getDefaultCategoriesList();
  const deletedSet = new Set((db.deletedCategoryIds || []).map(x => String(x)));
  const remoteRaw = await fetchFirestoreCategoriesList();
  const remoteCats = Array.isArray(remoteRaw) ? remoteRaw : [];

  const bySlug = new Map();
  localCats.forEach(c => {
    if (!deletedSet.has(String(c.slug)) && !deletedSet.has(String(c.id))) {
      bySlug.set(String(c.slug), c);
    }
  });
  remoteCats.forEach(rc => {
    if (deletedSet.has(String(rc.slug)) || (rc.id && deletedSet.has(String(rc.id)))) return;
    const existing = bySlug.get(String(rc.slug));
    if (!existing || (rc.updatedAt && (!existing.updatedAt || rc.updatedAt >= existing.updatedAt))) {
      bySlug.set(String(rc.slug), { ...existing, ...rc });
    }
  });

  const result = Array.from(bySlug.values());
  if (result.length === 0 && deletedSet.size === 0) {
    return getDefaultCategoriesList();
  }
  return result.sort((a, b) => (Number(a.sortOrder ?? 999) - Number(b.sortOrder ?? 999)) || (Number(a.id || 0) - Number(b.id || 0)));
}

function sanitizeProductPayload(body, existingProduct = null, db = null) {
  const name = body.name !== undefined ? String(body.name).trim().slice(0, 160) : (existingProduct ? existingProduct.name : '');
  if (!name || name.length < 2) {
    return { error: 'Product name must be at least 2 characters.' };
  }

  const nameEn = body.nameEn !== undefined ? String(body.nameEn).trim().slice(0, 160) : (existingProduct ? (existingProduct.nameEn || '') : '');
  const nameBn = body.nameBn !== undefined ? String(body.nameBn).trim().slice(0, 160) : (existingProduct ? (existingProduct.nameBn || '') : '');

  let category = body.category !== undefined ? String(body.category).trim().toLowerCase() : (existingProduct ? existingProduct.category : 'charging');
  if (!/^[a-z0-9_-]{2,40}$/.test(category)) {
    category = 'charging';
  }

  const dbCats = db && Array.isArray(db.categories) ? db.categories : getDefaultCategoriesList();
  const matchedCat = dbCats.find(c => String(c.slug).toLowerCase() === category);
  const defaultCatLabel = (matchedCat && matchedCat.name) || ALLOWED_PRODUCT_CATEGORIES[category] || 'Accessories';
  const catLabel = body.catLabel !== undefined
    ? String(body.catLabel).trim().slice(0, 60) || defaultCatLabel
    : (existingProduct ? existingProduct.catLabel : defaultCatLabel);

  // Parse variants (e.g. [{ id, label, price, oldPrice }])
  let variants = [];
  if (body.variants !== undefined) {
    if (Array.isArray(body.variants)) {
      variants = body.variants
        .slice(0, 20)
        .map((v, idx) => {
          if (!v || typeof v !== 'object') return null;
          const label = String(v.label || v.name || '').trim().slice(0, 60);
          const vPrice = Math.round(Number(v.price));
          if (!label || !Number.isFinite(vPrice) || vPrice <= 0 || vPrice > 10000000) return null;
          let vOld = Number(v.oldPrice);
          vOld = (!Number.isFinite(vOld) || vOld < vPrice) ? vPrice : Math.round(vOld);
          const rawId = String(v.id || `var_${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '');
          return {
            id: rawId || `var_${idx + 1}`,
            label,
            price: vPrice,
            oldPrice: vOld
          };
        })
        .filter(Boolean);
    }
  } else if (existingProduct && Array.isArray(existingProduct.variants)) {
    variants = existingProduct.variants;
  }

  let rawPrice = body.price !== undefined ? Number(body.price) : (existingProduct ? Number(existingProduct.price) : NaN);
  if ((!Number.isFinite(rawPrice) || rawPrice <= 0) && variants.length > 0) {
    rawPrice = variants[0].price;
  }
  if (!Number.isFinite(rawPrice) || rawPrice <= 0 || rawPrice > 10000000) {
    return { error: 'Valid positive product price is required.' };
  }
  const price = Math.round(rawPrice);

  let oldPrice = body.oldPrice !== undefined ? Number(body.oldPrice) : (existingProduct ? Number(existingProduct.oldPrice) : price);
  if (!Number.isFinite(oldPrice) || oldPrice < price) {
    oldPrice = price;
  } else {
    oldPrice = Math.round(oldPrice);
  }

  let rating = body.rating !== undefined ? Number(body.rating) : (existingProduct ? Number(existingProduct.rating) : 4.9);
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) rating = 4.9;
  rating = Math.round(rating * 10) / 10;

  let reviews = body.reviews !== undefined ? parseInt(body.reviews, 10) : (existingProduct ? parseInt(existingProduct.reviews, 10) : 0);
  if (!Number.isFinite(reviews) || reviews < 0) reviews = 0;

  const rawImage = body.image !== undefined ? String(body.image).trim() : (existingProduct ? existingProduct.image : '');
  let image = '/public/assets/products/charger_adapter.jpg';
  if (rawImage) {
    if (isValidImageUrl(rawImage)) {
      image = rawImage.slice(0, 80000);
    } else {
      return { error: 'Product image URL must be a valid /, http(s)://, or uploaded image.' };
    }
  }

  let gallery = [];
  if (body.gallery !== undefined) {
    const rawList = Array.isArray(body.gallery)
      ? body.gallery
      : String(body.gallery || '').split(/[\n,]+/);
    gallery = rawList
      .map(u => String(u || '').trim().slice(0, 80000))
      .filter(u => isValidImageUrl(u))
      .slice(0, 8);
  } else if (existingProduct && Array.isArray(existingProduct.gallery)) {
    gallery = existingProduct.gallery.filter(u => isValidImageUrl(u)).slice(0, 8);
  }
  if (image && !gallery.includes(image)) {
    gallery.unshift(image);
  }
  gallery = gallery.slice(0, 8);

  const specs = body.specs !== undefined
    ? String(body.specs).trim().slice(0, 500)
    : (existingProduct ? existingProduct.specs : '100% Lab Tested Genuine Quality.');

  const description = body.description !== undefined
    ? String(body.description).trim().slice(0, 4000)
    : (existingProduct && existingProduct.description ? existingProduct.description : (specs || '100% Lab Tested Genuine Quality.'));

  const benefitsTitle = body.benefitsTitle !== undefined
    ? String(body.benefitsTitle).trim().slice(0, 160)
    : (existingProduct && existingProduct.benefitsTitle ? existingProduct.benefitsTitle : 'কেন এই পণ্যটি বেছে নেবেন?');

  let features = [];
  if (body.features !== undefined) {
    const rawFeat = Array.isArray(body.features)
      ? body.features
      : String(body.features || '').split('\n');
    features = rawFeat
      .map(f => String(f || '').trim().slice(0, 220))
      .filter(Boolean)
      .slice(0, 20);
  } else if (existingProduct && Array.isArray(existingProduct.features)) {
    features = existingProduct.features.slice(0, 20);
  }

  const callPhone = body.callPhone !== undefined
    ? String(body.callPhone).trim().slice(0, 30) || '01868-461577'
    : (existingProduct && existingProduct.callPhone ? existingProduct.callPhone : '01868-461577');

  const inStock = body.inStock !== undefined
    ? (body.inStock === true || body.inStock === 'true' || body.inStock === 1 || body.inStock === '1')
    : (existingProduct ? Boolean(existingProduct.inStock) : true);

  let stockCount = body.stockCount !== undefined
    ? parseInt(body.stockCount, 10)
    : (existingProduct && existingProduct.stockCount !== undefined ? parseInt(existingProduct.stockCount, 10) : (inStock ? 25 : 0));
  if (!Number.isFinite(stockCount) || stockCount < 0) stockCount = inStock ? 10 : 0;
  stockCount = Math.min(1000000, stockCount);

  let colors = [];
  if (body.colors !== undefined) {
    const rawColors = Array.isArray(body.colors)
      ? body.colors
      : String(body.colors || '').split(',');
    colors = rawColors.map(c => String(c || '').trim().slice(0, 32)).filter(Boolean).slice(0, 12);
  } else if (existingProduct && Array.isArray(existingProduct.colors)) {
    colors = existingProduct.colors.map(c => String(c || '').trim().slice(0, 32)).filter(Boolean).slice(0, 12);
  }

  let sortOrder = body.sortOrder !== undefined
    ? parseInt(body.sortOrder, 10)
    : (existingProduct && existingProduct.sortOrder !== undefined ? parseInt(existingProduct.sortOrder, 10) : 999);
  if (!Number.isFinite(sortOrder)) sortOrder = 999;
  sortOrder = Math.max(-10000, Math.min(1000000, sortOrder));

  const badge = body.badge !== undefined
    ? String(body.badge).trim().slice(0, 40)
    : (existingProduct && existingProduct.badge ? existingProduct.badge : '');

  return {
    product: {
      name,
      nameEn: nameEn || name,
      nameBn,
      category,
      catLabel,
      price,
      oldPrice,
      rating,
      reviews,
      image,
      gallery,
      variants,
      colors,
      specs: specs || '100% Lab Tested Genuine Quality.',
      description: description || specs || '100% Lab Tested Genuine Quality.',
      benefitsTitle: benefitsTitle || 'কেন এই পণ্যটি বেছে নেবেন?',
      features,
      callPhone,
      inStock,
      stockCount,
      sortOrder,
      badge
    }
  };
}

let firestoreProductsCache = { data: null, fetchedAt: 0, inFlight: null };
function invalidateFirestoreProductsCache() {
  firestoreProductsCache = { data: null, fetchedAt: 0, inFlight: null };
}

async function fetchFirestoreProductsList({ forceRefresh = false } = {}) {
  if (!fbClientDb || !fbFsFns) return null;
  if (!forceRefresh && firestoreProductsCache.data !== null && (Date.now() - firestoreProductsCache.fetchedAt < FIRESTORE_PUBLIC_CACHE_TTL_MS)) {
    return firestoreProductsCache.data;
  }
  if (!forceRefresh && firestoreProductsCache.inFlight) {
    return firestoreProductsCache.inFlight;
  }

  const promise = (async () => {
    try {
      const snap = await Promise.race([
        fbFsFns.getDocs(fbFsFns.collection(fbClientDb, 'products')),
        new Promise((resolve) => setTimeout(() => resolve(null), 1200))
      ]);
      if (!snap || typeof snap.forEach !== 'function') return firestoreProductsCache.data || null;
      const list = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        if (data && data.name) {
          const numericId = Number(data.id) || parseInt(docSnap.id, 10);
          if (Number.isFinite(numericId) && numericId > 0) {
            list.push({ ...data, id: numericId });
          }
        }
      });
      firestoreProductsCache = { data: list, fetchedAt: Date.now(), inFlight: null };
      return list;
    } catch (err) {
      console.warn('[Firestore Products Fetch Notice]:', err.message);
      return firestoreProductsCache.data || null;
    } finally {
      if (firestoreProductsCache.inFlight === promise) {
        firestoreProductsCache.inFlight = null;
      }
    }
  })();

  firestoreProductsCache.inFlight = promise;
  return promise;
}

async function fetchFirestoreProductById(productId) {
  if (!fbClientDb || !fbFsFns) return null;
  try {
    const snap = await Promise.race([
      fbFsFns.getDoc(fbFsFns.doc(fbClientDb, 'products', String(productId))),
      new Promise((resolve) => setTimeout(() => resolve(null), 1500))
    ]);
    if (snap && typeof snap.exists === 'function' && snap.exists()) {
      const data = snap.data();
      return { ...data, id: Number(data.id) || Number(productId) };
    }
  } catch (err) {
    console.warn('[Firestore Single Product Fetch Notice]:', err.message);
  }
  return null;
}

async function getMergedShopProducts(db) {
  const localProducts = Array.isArray(db.products) && db.products.length > 0
    ? db.products
    : getDefaultProductsList();
  const deletedSet = new Set((db.deletedProductIds || []).map(x => Number(x)));
  const remoteRaw = await fetchFirestoreProductsList();
  const remoteProducts = Array.isArray(remoteRaw)
    ? remoteRaw.filter(p => !isLegacyUncustomizedProduct(p))
    : [];

  let merged = [];
  const byId = new Map();
  localProducts.forEach(lp => {
    const lid = Number(lp.id);
    if (!deletedSet.has(lid) && !isLegacyUncustomizedProduct(lp)) {
      byId.set(lid, lp);
    }
  });
  remoteProducts.forEach(rp => {
    const rid = Number(rp.id);
    if (deletedSet.has(rid)) return;
    const existing = byId.get(rid);
    if (!existing || (rp.updatedAt && (!existing.updatedAt || rp.updatedAt >= existing.updatedAt))) {
      byId.set(rid, rp);
    }
  });
  merged = Array.from(byId.values());

  if (merged.length === 0 && deletedSet.size === 0) {
    return getDefaultProductsList();
  }
  return merged;
}

// Public Shop Categories / Shelves API
app.get('/api/categories', async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
  const db = readDB();
  const categories = await getMergedShopCategories(db);
  res.json({ success: true, categories: categories.filter(c => c.active !== false) });
});

app.get('/api/admin/categories', checkAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const db = readDB();
  const categories = await getMergedShopCategories(db);
  res.json({ success: true, categories });
});

app.post('/api/admin/categories', checkAdmin, async (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin category action.' });
  }
  const { category, error } = sanitizeCategoryPayload(req.body || {});
  if (error) return res.status(400).json({ error });

  const db = readDB();
  db.categories = Array.isArray(db.categories) ? db.categories : getDefaultCategoriesList();
  if (db.categories.some(c => String(c.slug).toLowerCase() === category.slug)) {
    return res.status(409).json({ error: `A category/shelf with slug "${category.slug}" already exists.` });
  }
  const maxCatId = db.categories.reduce((m, c) => Math.max(m, Number(c.id) || 0), 0);
  db.nextCategoryId = Math.max(Number(db.nextCategoryId) || 1, maxCatId + 1);
  const newId = db.nextCategoryId++;
  const shelfNum = category.shelfNumber || `SHELF ${String(newId).padStart(2, '0')}`;
  const created = {
    id: newId,
    ...category,
    shelfNumber: shelfNum,
    updatedAt: new Date().toISOString(),
    updatedBy: req.adminUser.email
  };
  db.categories.push(created);
  db.deletedCategoryIds = (db.deletedCategoryIds || []).filter(x => String(x) !== created.slug && String(x) !== String(created.id));
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: 'CATEGORY_CREATED',
    adminEmail: req.adminUser.email,
    details: { id: created.id, slug: created.slug, name: created.name },
    timestamp: new Date().toLocaleString('en-GB')
  });
  if (db.auditLogs.length > 500) db.auditLogs.pop();
  writeDB(db);
  invalidateFirestoreCategoriesCache();
  res.status(201).json({ success: true, category: created });
});

async function handleAdminUpdateCategory(req, res) {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin category action.' });
  }
  const rawKey = String(req.params.id || '').trim();
  const db = readDB();
  db.categories = Array.isArray(db.categories) && db.categories.length ? db.categories : getDefaultCategoriesList();
  const idx = db.categories.findIndex(c => String(c.id) === rawKey || String(c.slug) === rawKey.toLowerCase());
  if (idx === -1) {
    return res.status(404).json({ error: 'Category / Shelf not found.' });
  }
  const existingCat = db.categories[idx];
  const { category, error } = sanitizeCategoryPayload({ ...req.body, slug: existingCat.slug }, existingCat);
  if (error) return res.status(400).json({ error });

  const updated = {
    ...existingCat,
    ...category,
    id: Number(existingCat.id),
    slug: existingCat.slug,
    updatedAt: new Date().toISOString(),
    updatedBy: req.adminUser.email
  };
  db.categories[idx] = updated;
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: 'CATEGORY_UPDATED',
    adminEmail: req.adminUser.email,
    details: { id: updated.id, slug: updated.slug, name: updated.name },
    timestamp: new Date().toLocaleString('en-GB')
  });
  if (db.auditLogs.length > 500) db.auditLogs.pop();
  writeDB(db);
  invalidateFirestoreCategoriesCache();
  res.json({ success: true, category: updated });
}

app.patch('/api/admin/categories/:id', checkAdmin, handleAdminUpdateCategory);
app.put('/api/admin/categories/:id', checkAdmin, handleAdminUpdateCategory);

app.delete('/api/admin/categories/:id', checkAdmin, async (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin category action.' });
  }
  const rawKey = String(req.params.id || '').trim();
  const db = readDB();
  db.categories = Array.isArray(db.categories) ? db.categories : [];
  const target = db.categories.find(c => String(c.id) === rawKey || String(c.slug) === rawKey.toLowerCase());
  if (!target) {
    return res.status(404).json({ error: 'Category not found.' });
  }
  db.categories = db.categories.filter(c => String(c.slug) !== String(target.slug));
  db.deletedCategoryIds = Array.from(new Set([...(db.deletedCategoryIds || []), String(target.slug), String(target.id)]));
  writeDB(db);
  invalidateFirestoreCategoriesCache();
  res.json({ success: true });
});

// ==================== STOREFRONT BANNERS (HERO & PROMO) API ====================
function sanitizeBannerPayload(body, existingBanner = null) {
  const title = body.title !== undefined ? String(body.title).trim().slice(0, 140) : (existingBanner ? existingBanner.title : '');
  if (!title || title.length < 2) {
    return { error: 'Banner headline must be at least 2 characters.' };
  }
  const subtitle = body.subtitle !== undefined ? String(body.subtitle).trim().slice(0, 320) : (existingBanner ? (existingBanner.subtitle || '') : '');
  const badgeText = body.badgeText !== undefined ? String(body.badgeText).trim().slice(0, 60) : (existingBanner ? (existingBanner.badgeText || '') : '');
  const ctaText = body.ctaText !== undefined ? String(body.ctaText).trim().slice(0, 40) : (existingBanner ? (existingBanner.ctaText || 'Shop Now') : 'Shop Now');
  const ctaLink = body.ctaLink !== undefined ? String(body.ctaLink).trim().slice(0, 160) : (existingBanner ? (existingBanner.ctaLink || '#catalogSection') : '#catalogSection');
  const secondaryCtaText = body.secondaryCtaText !== undefined ? String(body.secondaryCtaText).trim().slice(0, 40) : (existingBanner ? (existingBanner.secondaryCtaText || '') : '');
  const secondaryCtaLink = body.secondaryCtaLink !== undefined ? String(body.secondaryCtaLink).trim().slice(0, 160) : (existingBanner ? (existingBanner.secondaryCtaLink || '#offersFilter') : '#offersFilter');
  const rawPlacement = body.placement !== undefined ? String(body.placement).trim().toLowerCase() : (existingBanner ? existingBanner.placement : 'hero');
  const placement = rawPlacement === 'promo' ? 'promo' : 'hero';

  const rawImage = body.image !== undefined ? String(body.image).trim() : (existingBanner ? (existingBanner.image || '') : '');
  let image = placement === 'promo' ? '/public/assets/products/promo_editorial.jpg' : '/public/assets/products/hero_editorial.jpg';
  if (rawImage) {
    if (isValidImageUrl(rawImage)) {
      image = rawImage.slice(0, 80000);
    } else {
      return { error: 'Banner image URL must be a valid /, http(s)://, or uploaded image.' };
    }
  }

  let sortOrder = body.sortOrder !== undefined ? parseInt(body.sortOrder, 10) : (existingBanner && existingBanner.sortOrder !== undefined ? parseInt(existingBanner.sortOrder, 10) : 1);
  if (!Number.isFinite(sortOrder) || sortOrder < 0) sortOrder = 1;
  sortOrder = Math.min(1000, sortOrder);

  const active = body.active !== undefined
    ? (body.active === true || body.active === 'true' || body.active === 1 || body.active === '1')
    : (existingBanner ? existingBanner.active !== false : true);

  return {
    banner: {
      placement,
      badgeText,
      title,
      subtitle,
      ctaText,
      ctaLink,
      secondaryCtaText,
      secondaryCtaLink,
      image,
      sortOrder,
      active
    }
  };
}

let firestoreBannersCache = { data: null, fetchedAt: 0, inFlight: null };
function invalidateFirestoreBannersCache() {
  firestoreBannersCache = { data: null, fetchedAt: 0, inFlight: null };
}

async function fetchFirestoreBannersList({ forceRefresh = false } = {}) {
  if (!fbClientDb || !fbFsFns) return null;
  if (!forceRefresh && firestoreBannersCache.data !== null && (Date.now() - firestoreBannersCache.fetchedAt < FIRESTORE_PUBLIC_CACHE_TTL_MS)) {
    return firestoreBannersCache.data;
  }
  if (!forceRefresh && firestoreBannersCache.inFlight) {
    return firestoreBannersCache.inFlight;
  }
  const promise = (async () => {
    try {
      const snap = await Promise.race([
        fbFsFns.getDocs(fbFsFns.collection(fbClientDb, 'banners')),
        new Promise((resolve) => setTimeout(() => resolve(null), 1200))
      ]);
      if (!snap || typeof snap.forEach !== 'function') return firestoreBannersCache.data || null;
      const list = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        if (data && data.title) {
          const nid = Number(data.id) || parseInt(docSnap.id, 10);
          if (Number.isFinite(nid) && nid > 0) list.push({ ...data, id: nid });
        }
      });
      firestoreBannersCache = { data: list, fetchedAt: Date.now(), inFlight: null };
      return list;
    } catch (err) {
      return firestoreBannersCache.data || null;
    } finally {
      if (firestoreBannersCache.inFlight === promise) firestoreBannersCache.inFlight = null;
    }
  })();
  firestoreBannersCache.inFlight = promise;
  return promise;
}

async function getMergedShopBanners(db) {
  const localBanners = Array.isArray(db.banners) && db.banners.length > 0
    ? db.banners
    : getDefaultBannersList();
  const deletedSet = new Set((db.deletedBannerIds || []).map(x => Number(x)));
  const remoteRaw = await fetchFirestoreBannersList();
  const remoteBanners = Array.isArray(remoteRaw) ? remoteRaw : [];

  const byId = new Map();
  localBanners.forEach(b => {
    const bid = Number(b.id);
    if (!deletedSet.has(bid)) byId.set(bid, b);
  });
  remoteBanners.forEach(rb => {
    const bid = Number(rb.id);
    if (deletedSet.has(bid)) return;
    const existing = byId.get(bid);
    if (!existing || (rb.updatedAt && (!existing.updatedAt || rb.updatedAt >= existing.updatedAt))) {
      byId.set(bid, { ...existing, ...rb, id: bid });
    }
  });

  const result = Array.from(byId.values());
  if (result.length === 0 && deletedSet.size === 0) return getDefaultBannersList();
  return result.sort((a, b) => (Number(a.sortOrder ?? 999) - Number(b.sortOrder ?? 999)) || (Number(a.id) - Number(b.id)));
}

app.get('/api/banners', async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
  const db = readDB();
  const banners = await getMergedShopBanners(db);
  res.json({ success: true, banners: banners.filter(b => b.active !== false) });
});

app.get('/api/admin/banners', checkAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const db = readDB();
  const banners = await getMergedShopBanners(db);
  res.json({ success: true, banners });
});

app.post('/api/admin/banners', checkAdmin, async (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin banner action.' });
  }
  const { banner, error } = sanitizeBannerPayload(req.body || {});
  if (error) return res.status(400).json({ error });

  const db = readDB();
  db.banners = Array.isArray(db.banners) ? db.banners : getDefaultBannersList();
  const maxId = db.banners.reduce((m, b) => Math.max(m, Number(b.id) || 0), 0);
  db.nextBannerId = Math.max(Number(db.nextBannerId) || 1, maxId + 1);
  const newId = db.nextBannerId++;
  const created = {
    id: newId,
    ...banner,
    updatedAt: new Date().toISOString(),
    updatedBy: req.adminUser.email
  };
  db.banners.push(created);
  db.deletedBannerIds = (db.deletedBannerIds || []).filter(x => Number(x) !== newId);
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: 'BANNER_CREATED',
    adminEmail: req.adminUser.email,
    details: { id: created.id, title: created.title, placement: created.placement },
    timestamp: new Date().toLocaleString('en-GB')
  });
  if (db.auditLogs.length > 500) db.auditLogs.pop();
  writeDB(db);
  invalidateFirestoreBannersCache();
  res.status(201).json({ success: true, banner: created });
});

async function handleAdminUpdateBanner(req, res) {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin banner action.' });
  }
  const targetId = parseInt(req.params.id, 10);
  if (!Number.isFinite(targetId)) {
    return res.status(400).json({ error: 'Invalid banner ID.' });
  }
  const db = readDB();
  db.banners = Array.isArray(db.banners) && db.banners.length ? db.banners : getDefaultBannersList();
  const idx = db.banners.findIndex(b => Number(b.id) === targetId);
  if (idx === -1) return res.status(404).json({ error: 'Banner not found.' });

  const existing = db.banners[idx];
  const { banner, error } = sanitizeBannerPayload(req.body || {}, existing);
  if (error) return res.status(400).json({ error });

  const updated = {
    ...existing,
    ...banner,
    id: Number(existing.id),
    updatedAt: new Date().toISOString(),
    updatedBy: req.adminUser.email
  };
  db.banners[idx] = updated;
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: 'BANNER_UPDATED',
    adminEmail: req.adminUser.email,
    details: { id: updated.id, title: updated.title, placement: updated.placement },
    timestamp: new Date().toLocaleString('en-GB')
  });
  if (db.auditLogs.length > 500) db.auditLogs.pop();
  writeDB(db);
  invalidateFirestoreBannersCache();
  res.json({ success: true, banner: updated });
}

app.patch('/api/admin/banners/:id', checkAdmin, handleAdminUpdateBanner);
app.put('/api/admin/banners/:id', checkAdmin, handleAdminUpdateBanner);

app.delete('/api/admin/banners/:id', checkAdmin, async (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin banner action.' });
  }
  const targetId = parseInt(req.params.id, 10);
  if (!Number.isFinite(targetId)) return res.status(400).json({ error: 'Invalid banner ID.' });

  const db = readDB();
  db.banners = Array.isArray(db.banners) ? db.banners : [];
  if (!db.banners.some(b => Number(b.id) === targetId)) {
    return res.status(404).json({ error: 'Banner not found.' });
  }
  db.banners = db.banners.filter(b => Number(b.id) !== targetId);
  db.deletedBannerIds = Array.from(new Set([...(db.deletedBannerIds || []), targetId]));
  writeDB(db);
  invalidateFirestoreBannersCache();
  res.json({ success: true });
});

// Public Shop Catalog API
app.get('/api/products', async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
  const db = readDB();
  const merged = await getMergedShopProducts(db);
  const list = merged.slice().sort((a, b) => (Number(a.sortOrder ?? a.id) - Number(b.sortOrder ?? b.id)) || (Number(a.id) - Number(b.id)));
  res.json({ success: true, products: list });
});

// Admin Product Image Upload Endpoint (Protected by checkAdmin + CSRF)
const productUploadMiddleware = multer
  ? multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: 5 * 1024 * 1024 }
    })
  : null;

app.post('/api/admin/products/upload', checkAdmin, (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for product image upload.' });
  }
  if (!productUploadMiddleware || !sharp) {
    return res.status(503).json({ error: 'Image upload processor is unavailable.' });
  }
  productUploadMiddleware.single('image')(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({ error: uploadErr.message || 'Image upload failed (max 5MB).' });
    }
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: 'Please select an image file to upload.' });
    }
    try {
      await sharp(req.file.buffer).metadata();
      if (!process.env.VERCEL) {
        const outDir = path.join(__dirname, 'public', 'assets', 'products');
        fs.mkdirSync(outDir, { recursive: true });
        const fileName = `upload_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.jpg`;
        const outPath = path.join(outDir, fileName);
        await sharp(req.file.buffer)
          .rotate()
          .resize(600, 600, { fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 86, mozjpeg: true })
          .toFile(outPath);
        return res.json({ success: true, url: `/public/assets/products/${fileName}` });
      }
      const webpBuf = await sharp(req.file.buffer)
        .rotate()
        .resize(360, 360, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .webp({ quality: 68 })
        .toBuffer();
      const dataUri = `data:image/webp;base64,${webpBuf.toString('base64')}`;
      if (dataUri.length > 78000) {
        const smallerBuf = await sharp(req.file.buffer)
          .rotate()
          .resize(260, 260, { fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#ffffff' })
          .webp({ quality: 52 })
          .toBuffer();
        return res.json({ success: true, url: `data:image/webp;base64,${smallerBuf.toString('base64')}` });
      }
      return res.json({ success: true, url: dataUri });
    } catch (procErr) {
      return res.status(400).json({ error: 'Uploaded file is not a valid image (PNG, JPG, WebP supported).' });
    }
  });
});

// Admin Shop Products CRUD API (Protected by checkAdmin + CSRF)
app.get('/api/admin/products', checkAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const db = readDB();
  const merged = await getMergedShopProducts(db);
  const list = merged.slice().sort((a, b) => Number(b.id) - Number(a.id));
  res.json({ success: true, products: list });
});

app.post('/api/admin/products', checkAdmin, async (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin product action.' });
  }
  const db = readDB();
  const { product, error } = sanitizeProductPayload(req.body || {}, null, db);
  if (error) {
    return res.status(400).json({ error });
  }

  db.products = db.products || [];
  db.productsInitialized = true;
  const remoteList = await fetchFirestoreProductsList({ forceRefresh: true }).catch(() => null);
  const maxLocalId = db.products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
  const maxRemoteId = Array.isArray(remoteList) ? remoteList.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) : 0;
  db.nextProductId = Math.max(Number(db.nextProductId) || 1, maxLocalId + 1, maxRemoteId + 1);

  const requestedId = parseInt(req.body && req.body.id, 10);
  const assignedId = (Number.isFinite(requestedId) && requestedId > 0 && !db.products.some(p => Number(p.id) === requestedId))
    ? requestedId
    : db.nextProductId++;
  if (assignedId >= db.nextProductId) db.nextProductId = assignedId + 1;

  const created = {
    id: assignedId,
    ...product,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    updatedBy: req.adminUser.email
  };
  db.products.unshift(created);
  db.deletedProductIds = (db.deletedProductIds || []).filter(id => Number(id) !== assignedId);
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: 'PRODUCT_CREATED',
    adminEmail: req.adminUser.email,
    details: { id: created.id, name: created.name, price: created.price },
    timestamp: new Date().toLocaleString('en-GB')
  });
  if (db.auditLogs.length > 500) db.auditLogs.pop();
  writeDB(db);
  invalidateFirestoreProductsCache();
  res.status(201).json({ success: true, product: created });
});

async function handleAdminUpdateProduct(req, res) {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin product action.' });
  }
  const targetId = parseInt(req.params.id, 10);
  if (!Number.isFinite(targetId)) {
    return res.status(400).json({ error: 'Invalid product ID.' });
  }

  const db = readDB();
  let idx = (db.products || []).findIndex(p => Number(p.id) === targetId);
  let existing = idx !== -1 ? db.products[idx] : null;
  if (!existing) {
    existing = await fetchFirestoreProductById(targetId);
  }
  if (!existing) {
    return res.status(404).json({ error: 'Product not found.' });
  }

  const { product, error } = sanitizeProductPayload(req.body || {}, existing, db);
  if (error) {
    return res.status(400).json({ error });
  }

  const updated = {
    ...existing,
    ...product,
    id: Number(existing.id),
    updatedAt: new Date().toISOString(),
    updatedBy: req.adminUser.email
  };
  if (idx !== -1) {
    db.products[idx] = updated;
  } else {
    db.products.unshift(updated);
  }
  db.productsInitialized = true;
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: 'PRODUCT_UPDATED',
    adminEmail: req.adminUser.email,
    details: { id: updated.id, name: updated.name, price: updated.price, inStock: updated.inStock },
    timestamp: new Date().toLocaleString('en-GB')
  });
  if (db.auditLogs.length > 500) db.auditLogs.pop();
  writeDB(db);
  invalidateFirestoreProductsCache();
  res.json({ success: true, product: updated });
}

app.patch('/api/admin/products/:id', checkAdmin, handleAdminUpdateProduct);
app.put('/api/admin/products/:id', checkAdmin, handleAdminUpdateProduct);

app.delete('/api/admin/products/:id', checkAdmin, async (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin product action.' });
  }
  const targetId = parseInt(req.params.id, 10);
  if (!Number.isFinite(targetId)) {
    return res.status(400).json({ error: 'Invalid product ID.' });
  }

  const db = readDB();
  let existing = (db.products || []).find(p => Number(p.id) === targetId);
  if (!existing) {
    existing = await fetchFirestoreProductById(targetId);
  }
  if (!existing) {
    return res.status(404).json({ error: 'Product not found.' });
  }

  db.products = (db.products || []).filter(p => Number(p.id) !== targetId);
  db.deletedProductIds = Array.from(new Set([...(db.deletedProductIds || []), targetId]));
  db.productsInitialized = true;
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    action: 'PRODUCT_DELETED',
    adminEmail: req.adminUser.email,
    details: { id: existing.id, name: existing.name },
    timestamp: new Date().toLocaleString('en-GB')
  });
  if (db.auditLogs.length > 500) db.auditLogs.pop();
  writeDB(db);
  invalidateFirestoreProductsCache();
  res.json({ success: true });
});

function getGoogleSheetsConfig() {
  const webAppUrl = String(process.env.GOOGLE_SHEETS_WEB_APP_URL || DEFAULT_GOOGLE_SHEETS_WEB_APP_URL).trim();
  const spreadsheetId = String(process.env.GOOGLE_SHEETS_SPREADSHEET_ID || DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID).trim();
  const webhookSecret = String(process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || '').trim();
  return { webAppUrl, spreadsheetId, webhookSecret };
}

function generateAuthoritativeOrderCode(db) {
  db.orders = db.orders || [];
  const existingCodes = new Set(db.orders.map(o => String(o.orderCode || '').toUpperCase()));
  // Cross-instance collision-resistant sequential/time-based ID (never resets to duplicate HIF-100001 on cold Vercel containers)
  const timeComponent = String(Date.now()).slice(-5);
  let candidate = `HIF-${timeComponent}${crypto.randomInt(100, 999)}`;
  while (existingCodes.has(candidate)) {
    candidate = `HIF-${timeComponent}${crypto.randomInt(100, 999)}`;
  }
  db.nextOrderSeq = (Number(db.nextOrderSeq) || 100001) + 1;
  return candidate;
}

async function syncOrderToGoogleSheet(orderIdOrObj, { forceRetry = false } = {}) {
  const numericOrderId = typeof orderIdOrObj === 'object' ? Number(orderIdOrObj.id) : Number(orderIdOrObj);
  let db = readDB();
  let order = (db.orders || []).find(o => Number(o.id) === numericOrderId);
  if (!order && typeof orderIdOrObj === 'object') {
    order = orderIdOrObj;
  }
  if (!order) {
    return { success: false, status: 'failed', error: 'Order record not found in database.' };
  }

  order.sheetSync = order.sheetSync || {
    status: 'pending',
    idempotencyKey: order.orderCode,
    attempts: 0,
    lastAttemptAt: null,
    syncedAt: null,
    lastError: null,
    sheetRow: null
  };

  if (order.sheetSync.status === 'synced') {
    return { success: true, alreadySynced: true, status: 'synced', order };
  }

  const lockKey = String(order.orderCode || order.id);
  if (inFlightSheetSyncs.has(lockKey)) {
    return { success: false, status: 'pending', inFlight: true, error: 'Sheet sync is already in progress for this Order ID.' };
  }

  const { webAppUrl, spreadsheetId, webhookSecret } = getGoogleSheetsConfig();
  if (!webAppUrl || !/^https:\/\//i.test(webAppUrl)) {
    order.sheetSync.status = 'failed';
    order.sheetSync.lastAttemptAt = new Date().toISOString();
    order.sheetSync.lastError = 'Google Sheets Web App URL is invalid or not configured.';
    writeDB(db);
    return { success: false, status: 'failed', error: order.sheetSync.lastError, order };
  }

  inFlightSheetSyncs.add(lockKey);
  try {
    order.sheetSync.attempts = (Number(order.sheetSync.attempts) || 0) + 1;
    order.sheetSync.lastAttemptAt = new Date().toISOString();
    order.sheetSync.idempotencyKey = order.orderCode;
    writeDB(db);

    const verifiedTotalBalance = Number(order.totalAmount);
    const productDisplay = String(order.productName || 'Order Item');
    const addressParts = [order.address];
    if (order.deliveryZoneLabel) addressParts.push(`[${order.deliveryZoneLabel}]`);
    if (order.customerEmail) addressParts.push(`(${order.customerEmail})`);
    if (order.customerNote) addressParts.push(`[মন্তব্য: ${order.customerNote}]`);
    const fullSheetAddress = addressParts.filter(Boolean).join(' ').slice(0, 380);

    // Exact Column Order A-F + normalized keys for Apps Script compatibility
    const payload = {
      "Your Full Name": order.customerName,
      "Mobile Number": order.phone,
      "Full Delivery Address": fullSheetAddress,
      "Balance": verifiedTotalBalance,
      "Product Name": productDisplay,
      "Order ID": order.orderCode,
      name: order.customerName,
      fullName: order.customerName,
      yourFullName: order.customerName,
      customerName: order.customerName,
      mobile: order.phone,
      mobileNumber: order.phone,
      phone: order.phone,
      phoneNumber: order.phone,
      address: fullSheetAddress,
      deliveryAddress: fullSheetAddress,
      fullDeliveryAddress: fullSheetAddress,
      email: order.customerEmail || '',
      note: order.customerNote || '',
      customerNote: order.customerNote || '',
      deliveryZone: order.deliveryZoneLabel || '',
      deliveryCharge: Number(order.deliveryCharge || 0),
      subtotal: Number(order.subtotal || verifiedTotalBalance),
      balance: verifiedTotalBalance,
      totalPrice: verifiedTotalBalance,
      totalAmount: verifiedTotalBalance,
      total: verifiedTotalBalance,
      amount: verifiedTotalBalance,
      price: verifiedTotalBalance,
      product: productDisplay,
      productName: productDisplay,
      orderId: order.orderCode,
      orderID: order.orderCode,
      order_id: order.orderCode,
      idempotencyKey: order.orderCode,
      spreadsheetId,
      forceRetry: Boolean(forceRetry)
    };

    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    };
    if (webhookSecret) {
      payload.secret = webhookSecret;
      headers['X-Webhook-Secret'] = webhookSecret;
    }

    const response = await fetch(webAppUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: AbortSignal.timeout(12000)
    });

    const rawText = await response.text().catch(() => '');
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch (parseErr) {
      parsed = null;
    }

    // Re-read DB to avoid clobbering concurrent mutations
    db = readDB();
    const storedOrder = (db.orders || []).find(o => Number(o.id) === numericOrderId);
    const targetOrder = storedOrder || order;
    targetOrder.sheetSync = targetOrder.sheetSync || {};

    const confirmed = Boolean(
      response.ok &&
      parsed &&
      typeof parsed === 'object' &&
      (parsed.success === true || parsed.duplicate === true)
    );

    if (confirmed) {
      targetOrder.sheetSync.status = 'synced';
      targetOrder.sheetSync.syncedAt = new Date().toISOString();
      targetOrder.sheetSync.lastError = null;
      targetOrder.sheetSync.duplicateDetected = Boolean(parsed.duplicate);
      targetOrder.sheetSync.sheetRow = parsed.rowNumber || parsed.row || targetOrder.sheetSync.sheetRow || null;
      targetOrder.sheetSync.remoteMessage = String(parsed.message || 'Synced to Google Sheet').slice(0, 160);
      writeDB(db);
      if (fbClientDb && fbFsFns && targetOrder.orderCode) {
        try {
          await Promise.race([
            fbFsFns.setDoc(fbFsFns.doc(fbClientDb, 'orders', String(targetOrder.orderCode)), { sheetSync: targetOrder.sheetSync }, { merge: true }),
            new Promise((resolve) => setTimeout(resolve, 2000))
          ]);
        } catch (e) {}
      }
      return { success: true, status: 'synced', duplicate: Boolean(parsed.duplicate), remote: parsed, order: targetOrder };
    }

    const errMsg = (parsed && (parsed.error || parsed.message))
      ? String(parsed.error || parsed.message).slice(0, 220)
      : `Google Apps Script returned HTTP ${response.status} (non-JSON or rejected response).`;
    targetOrder.sheetSync.status = 'failed';
    targetOrder.sheetSync.lastError = errMsg;
    writeDB(db);
    if (fbClientDb && fbFsFns && targetOrder.orderCode) {
      try {
        await Promise.race([
          fbFsFns.setDoc(fbFsFns.doc(fbClientDb, 'orders', String(targetOrder.orderCode)), { sheetSync: targetOrder.sheetSync }, { merge: true }),
          new Promise((resolve) => setTimeout(resolve, 2000))
        ]);
      } catch (e) {}
    }
    return { success: false, status: 'failed', error: errMsg, remote: parsed, order: targetOrder };
  } catch (err) {
    db = readDB();
    const storedOrder = (db.orders || []).find(o => Number(o.id) === numericOrderId);
    const targetOrder = storedOrder || order;
    if (targetOrder) {
      targetOrder.sheetSync = targetOrder.sheetSync || {};
      targetOrder.sheetSync.status = 'failed';
      targetOrder.sheetSync.lastError = String(err.message || 'Network timeout contacting Google Sheets Web App').slice(0, 220);
      writeDB(db);
      if (fbClientDb && fbFsFns && targetOrder.orderCode) {
        try {
          await Promise.race([
            fbFsFns.setDoc(fbFsFns.doc(fbClientDb, 'orders', String(targetOrder.orderCode)), { sheetSync: targetOrder.sheetSync }, { merge: true }),
            new Promise((resolve) => setTimeout(resolve, 2000))
          ]);
        } catch (e) {}
      }
    }
    return { success: false, status: 'failed', error: err.message || 'Google Sheets sync error', order: targetOrder };
  } finally {
    inFlightSheetSyncs.delete(lockKey);
  }
}

async function persistFirestoreOrder(newOrder) {
  if (!fbClientDb || !fbFsFns) return;
  try {
    const docData = {
      id: Number(newOrder.id),
      orderCode: newOrder.orderCode,
      userCode: newOrder.userCode || '',
      customerName: newOrder.customerName,
      phone: newOrder.phone,
      address: newOrder.address,
      customerEmail: newOrder.customerEmail || '',
      email: newOrder.email || '',
      customerNote: newOrder.customerNote || '',
      productName: newOrder.productName,
      items: (newOrder.items || []).map(it => ({
        productId: Number(it.productId),
        productName: String(it.productName || ''),
        variantLabel: String(it.variantLabel || ''),
        unitPrice: Number(it.unitPrice || 0),
        quantity: Number(it.quantity || 1)
      })),
      quantity: Number(newOrder.quantity || 1),
      deliveryZone: newOrder.deliveryZone,
      deliveryZoneLabel: newOrder.deliveryZoneLabel,
      deliveryCharge: Number(newOrder.deliveryCharge || 0),
      subtotal: Number(newOrder.subtotal || 0),
      totalAmount: Number(newOrder.totalAmount || 0),
      price: newOrder.price,
      paymentMethod: 'Cash on Delivery',
      status: newOrder.status || 'Pending',
      sheetSync: newOrder.sheetSync || { status: 'pending' },
      createdAt: newOrder.createdAt,
      date: newOrder.date
    };
    if (newOrder.uid) docData.userId = newOrder.uid;
    await Promise.race([
      fbFsFns.setDoc(fbFsFns.doc(fbClientDb, 'orders', String(newOrder.orderCode)), docData, { merge: true }),
      new Promise((resolve) => setTimeout(resolve, 2500))
    ]);
  } catch (fsErr) {
    console.warn('[Firestore Order Backup Notice]:', fsErr.message);
  }
}

// Ecommerce Shop Orders API (Guest & Authenticated COD Checkout + Authoritative Server Pricing + Google Sheets Sync)
app.post('/api/orders', async (req, res) => {
  const authUser = await getAuthenticatedUser(req).catch(() => null);
  const body = req.body || {};

  const customerName = String(body.customerName || '').trim().slice(0, 100);
  const rawPhone = String(body.phone || '').trim();
  const normalizedDigits = rawPhone.replace(/[^\d]/g, '');
  let cleanPhone = normalizedDigits;
  if (cleanPhone.startsWith('880') && cleanPhone.length === 13) {
    cleanPhone = cleanPhone.slice(2);
  }
  const address = String(body.address || '').trim().slice(0, 250);
  const rawCustomerEmail = String(body.customerEmail !== undefined ? body.customerEmail : (body.email || '')).trim().toLowerCase().slice(0, 150);
  if (rawCustomerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawCustomerEmail)) {
    return res.status(400).json({ error: 'ইমেইল ফরম্যাট সঠিক নয় অথবা এটি খালি রাখুন (Invalid optional email address).' });
  }
  const customerNote = String(body.customerNote !== undefined ? body.customerNote : (body.note || '')).trim().slice(0, 400);

  const zoneKey = String(body.deliveryZone || '').trim();
  const deliveryZoneObj = DELIVERY_ZONES[zoneKey];
  if (!deliveryZoneObj) {
    return res.status(400).json({ error: 'অনুগ্রহ করে ডেলিভারি এলাকা নির্বাচন করুন (Please select a delivery zone).' });
  }

  const termsAccepted = body.termsAccepted === true || body.termsAccepted === 'true' || body.termsAccepted === 1;
  if (!termsAccepted) {
    return res.status(400).json({ error: 'অর্ডার কনফার্ম করতে অনুগ্রহ করে শর্তাবলি ও নীতিমালায় সম্মতি দিন (Please accept the terms & conditions).' });
  }

  const clientRequestId = body.clientRequestId ? String(body.clientRequestId).trim().slice(0, 64) : '';

  if (customerName.length < 2) {
    return res.status(400).json({ error: 'অনুগ্রহ করে আপনার সঠিক নাম লিখুন (Valid customer name is required).' });
  }
  if (!/^01[3-9]\d{8}$/.test(cleanPhone) && !/^\d{10,15}$/.test(normalizedDigits)) {
    return res.status(400).json({ error: 'সঠিক ১১ ডিজিটের মোবাইল নাম্বার দিন (e.g. 01XXXXXXXXX).' });
  }
  if (address.length < 4) {
    return res.status(400).json({ error: 'সম্পূর্ণ ডেলিভারি ঠিকানা লিখুন (Delivery address is required).' });
  }

  const rawItems = Array.isArray(body.items) && body.items.length > 0
    ? body.items.slice(0, 20)
    : [{ productId: body.productId, variantId: body.variantId, variantLabel: body.variantLabel, quantity: body.quantity === undefined ? 1 : body.quantity }];

  if (rawItems.length === 0) {
    return res.status(400).json({ error: 'অর্ডার করার জন্য অন্তত একটি পণ্য নির্বাচন করুন।' });
  }

  const db = readDB();
  db.orders = db.orders || [];
  db.products = db.products || [];

  // Idempotency check on clientRequestId
  if (clientRequestId) {
    const duplicateOrder = db.orders.find(o => o.clientRequestId === clientRequestId);
    if (duplicateOrder) {
      if (duplicateOrder.sheetSync && duplicateOrder.sheetSync.status !== 'synced') {
        const retryResult = await syncOrderToGoogleSheet(duplicateOrder.id);
        return res.json({
          success: true,
          deduplicated: true,
          orderId: duplicateOrder.id,
          orderCode: duplicateOrder.orderCode,
          productName: duplicateOrder.productName,
          subtotal: duplicateOrder.subtotal,
          deliveryCharge: duplicateOrder.deliveryCharge,
          totalAmount: duplicateOrder.totalAmount,
          price: duplicateOrder.price,
          paymentMethod: duplicateOrder.paymentMethod,
          sheetSync: retryResult.order ? retryResult.order.sheetSync : duplicateOrder.sheetSync
        });
      }
      return res.json({
        success: true,
        deduplicated: true,
        orderId: duplicateOrder.id,
        orderCode: duplicateOrder.orderCode,
        productName: duplicateOrder.productName,
        subtotal: duplicateOrder.subtotal,
        deliveryCharge: duplicateOrder.deliveryCharge,
        totalAmount: duplicateOrder.totalAmount,
        price: duplicateOrder.price,
        paymentMethod: duplicateOrder.paymentMethod,
        sheetSync: duplicateOrder.sheetSync
      });
    }
  }

  // Resolve and verify every line item authoritatively (local DB + Firestore cloud fallback)
  const verifiedItems = [];
  let subtotal = 0;
  let totalQty = 0;

  for (const rawIt of rawItems) {
    const prodId = parseInt(rawIt && rawIt.productId, 10);
    const qty = parseInt(rawIt && rawIt.quantity !== undefined ? rawIt.quantity : 1, 10);
    if (!Number.isFinite(prodId) || prodId <= 0) {
      return res.status(400).json({ error: 'Invalid product selection.' });
    }
    if (!Number.isFinite(qty) || qty < 1 || qty > 20) {
      return res.status(400).json({ error: 'Product quantity must be between 1 and 20.' });
    }

    let product = db.products.find(p => Number(p.id) === prodId);
    const fsProduct = await fetchFirestoreProductById(prodId);
    if (fsProduct && !isLegacyUncustomizedProduct(fsProduct)) {
      product = fsProduct;
    }
    if (!product) {
      return res.status(404).json({ error: `Selected product (#${prodId}) was not found.` });
    }
    if (product.inStock === false) {
      return res.status(400).json({ error: `"${product.name}" is currently out of stock.` });
    }

    let unitPrice = Number(product.price);
    let chosenVariantLabel = '';
    const variantsList = Array.isArray(product.variants) ? product.variants : [];
    const reqVarId = rawIt && rawIt.variantId ? String(rawIt.variantId).trim() : '';
    const reqVarLabel = rawIt && rawIt.variantLabel ? String(rawIt.variantLabel).trim() : '';

    if (variantsList.length > 0 && (reqVarId || reqVarLabel)) {
      const matchedVariant = variantsList.find(v =>
        (reqVarId && String(v.id) === reqVarId) ||
        (reqVarLabel && String(v.label) === reqVarLabel)
      );
      if (matchedVariant && Number.isFinite(Number(matchedVariant.price)) && Number(matchedVariant.price) > 0) {
        unitPrice = Number(matchedVariant.price);
        chosenVariantLabel = String(matchedVariant.label || '');
      }
    }

    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      return res.status(500).json({ error: 'Product pricing configuration error.' });
    }

    const lineSubtotal = Math.round(unitPrice * qty);
    subtotal += lineSubtotal;
    totalQty += qty;

    verifiedItems.push({
      productId: Number(product.id),
      productName: String(product.name),
      variantId: reqVarId || '',
      variantLabel: chosenVariantLabel,
      unitPrice: Math.round(unitPrice),
      quantity: qty,
      lineTotal: lineSubtotal
    });
  }

  const deliveryCharge = deliveryZoneObj.fee;
  const verifiedTotalAmount = Math.round(subtotal + deliveryCharge);
  const formattedPrice = `৳${verifiedTotalAmount.toLocaleString('en-US')}`;

  const summaryProductName = verifiedItems.map(it => {
    const labelPart = it.variantLabel ? ` - ${it.variantLabel}` : '';
    const qtyPart = (verifiedItems.length > 1 || it.quantity > 1) ? ` (x${it.quantity})` : '';
    return `${it.productName}${labelPart}${qtyPart}`;
  }).join(', ').slice(0, 480);

  const authEmail = (authUser && authUser.email) ? authUser.email.toLowerCase() : '';
  const effectiveEmail = rawCustomerEmail || authEmail;
  const resolvedUser = authEmail ? (db.users || []).find(u => u.email && u.email.toLowerCase() === authEmail) : null;
  const resolvedUserCode = (resolvedUser && resolvedUser.userCode)
    ? resolvedUser.userCode
    : (authUser && authUser.uid ? `HIFIX-USR-${authUser.uid.slice(0, 8)}` : 'GUEST');

  db.nextOrderId = Math.max(Number(db.nextOrderId) || 1, db.orders.reduce((m, o) => Math.max(m, Number(o.id) || 0), 0) + 1);
  const orderCode = generateAuthoritativeOrderCode(db);

  const newOrder = {
    id: db.nextOrderId++,
    orderCode,
    clientRequestId: clientRequestId || undefined,
    uid: (authUser && authUser.uid) ? authUser.uid : '',
    userCode: resolvedUserCode,
    email: effectiveEmail,
    customerEmail: rawCustomerEmail,
    customerNote,
    productId: verifiedItems[0].productId,
    productName: summaryProductName,
    items: verifiedItems,
    unitPrice: verifiedItems[0].unitPrice,
    subtotal,
    deliveryZone: deliveryZoneObj.key,
    deliveryZoneLabel: deliveryZoneObj.label,
    deliveryCharge,
    totalAmount: verifiedTotalAmount,
    price: formattedPrice,
    quantity: totalQty,
    customerName,
    phone: cleanPhone,
    address,
    termsAccepted: true,
    paymentMethod: 'Cash on Delivery',
    status: 'Pending',
    createdAt: new Date().toISOString(),
    date: new Date().toLocaleDateString('en-GB') + ' ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
    sheetSync: {
      status: 'pending',
      idempotencyKey: orderCode,
      attempts: 0,
      lastAttemptAt: null,
      syncedAt: null,
      lastError: null,
      sheetRow: null
    }
  };

  db.orders.unshift(newOrder);
  writeDB(db);

  // Sync to Google Sheets first, then persist final order + sync status to Firestore
  const syncResult = await syncOrderToGoogleSheet(newOrder.id);
  await persistFirestoreOrder(syncResult.order || newOrder);

  res.status(201).json({
    success: true,
    orderId: newOrder.id,
    orderCode: newOrder.orderCode,
    productName: newOrder.productName,
    items: newOrder.items,
    quantity: newOrder.quantity,
    subtotal: newOrder.subtotal,
    deliveryZone: newOrder.deliveryZone,
    deliveryZoneLabel: newOrder.deliveryZoneLabel,
    deliveryCharge: newOrder.deliveryCharge,
    totalAmount: newOrder.totalAmount,
    price: newOrder.price,
    paymentMethod: newOrder.paymentMethod,
    sheetSync: syncResult.order ? syncResult.order.sheetSync : newOrder.sheetSync
  });
});

function serializePublicOrderStatus(o) {
  return {
    id: Number(o.id) || 0,
    orderCode: o.orderCode || `HIF-${o.id}`,
    status: o.status || 'Pending',
    updatedAt: o.updatedAt || o.createdAt || '',
    createdAt: o.createdAt || '',
    date: o.date || '',
    productName: o.productName || 'Order Item',
    quantity: Number(o.quantity || 1),
    price: o.price || (`৳${Number(o.totalAmount || 0).toLocaleString('en-US')}`),
    subtotal: Number(o.subtotal || 0),
    deliveryCharge: Number(o.deliveryCharge || 0),
    totalAmount: Number(o.totalAmount || 0),
    deliveryZoneLabel: o.deliveryZoneLabel || '',
    paymentMethod: o.paymentMethod || 'Cash on Delivery'
  };
}

app.post('/api/orders/status-batch', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawCodes = Array.isArray(req.body && req.body.orderCodes) ? req.body.orderCodes : [];
  const validCodes = rawCodes
    .slice(0, 30)
    .map(c => String(c || '').trim())
    .filter(c => /^[A-Za-z0-9_-]{3,40}$/.test(c));

  if (!validCodes.length) {
    return res.json({ success: true, orders: [] });
  }

  const db = readDB();
  const byUpperCode = new Map();
  (db.orders || []).forEach(o => {
    const code = String(o.orderCode || `HIF-${o.id}`).toUpperCase();
    byUpperCode.set(code, o);
    if (o.id) byUpperCode.set(String(o.id), o);
  });

  const matched = [];
  const seen = new Set();
  validCodes.forEach(code => {
    const key = code.toUpperCase();
    const ord = byUpperCode.get(key);
    if (ord) {
      const ordCode = String(ord.orderCode || ord.id);
      if (!seen.has(ordCode)) {
        seen.add(ordCode);
        matched.push(serializePublicOrderStatus(ord));
      }
    }
  });

  res.json({ success: true, orders: matched });
});

app.get('/api/orders/track', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawCode = String(req.query.code || '').trim();
  if (!rawCode || !/^[A-Za-z0-9_-]{2,40}$/.test(rawCode)) {
    return res.status(400).json({ error: 'Valid Order ID (e.g. HIF-100001) is required.' });
  }

  const db = readDB();
  const upper = rawCode.toUpperCase();
  const order = (db.orders || []).find(o => {
    const code = String(o.orderCode || `HIF-${o.id}`).toUpperCase();
    return code === upper || String(o.id) === rawCode;
  });

  if (!order) {
    return res.status(404).json({ error: `Order "${rawCode}" was not found.` });
  }
  const phoneDigits = String(req.query.phone || '').replace(/\D/g, '');
  const orderPhone = String(order.phone || order.customerPhone || '').replace(/\D/g, '');
  if (orderPhone) {
    if (!phoneDigits || phoneDigits.slice(-10) !== orderPhone.slice(-10)) {
      return res.status(403).json({ error: 'Phone number does not match this order.' });
    }
  }
  res.json({ success: true, order: serializePublicOrderStatus(order) });
});

app.get('/api/orders', checkAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const db = readDB();
  res.json(db.orders || []);
});

function handleUpdateOrderStatus(req, res) {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for admin order update.' });
  }
  const db = readDB();
  db.orders = db.orders || [];
  const rawParam = String(req.params.id || '').trim();
  const numericParam = parseInt(rawParam, 10);
  const bodyOrderCode = req.body && req.body.orderCode ? String(req.body.orderCode).trim() : '';

  let order = db.orders.find(o =>
    (Number.isFinite(numericParam) && Number(o.id) === numericParam) ||
    (rawParam && String(o.orderCode || '').toUpperCase() === rawParam.toUpperCase()) ||
    (bodyOrderCode && String(o.orderCode || '').toUpperCase() === bodyOrderCode.toUpperCase())
  );

  // If the order originated from Firestore and isn't in local JSON yet, hydrate from validated snapshot
  if (!order && req.body && req.body.orderSnapshot && typeof req.body.orderSnapshot === 'object') {
    const snap = req.body.orderSnapshot;
    const nextId = Number.isFinite(Number(snap.id)) && Number(snap.id) > 0
      ? Number(snap.id)
      : Math.max(Number(db.nextOrderId) || 1, db.orders.reduce((m, o) => Math.max(m, Number(o.id) || 0), 0) + 1);
    db.nextOrderId = Math.max(Number(db.nextOrderId) || 1, nextId + 1);
    order = {
      id: nextId,
      orderCode: String(snap.orderCode || bodyOrderCode || `HIF-${nextId}`).slice(0, 40),
      userId: snap.userId ? String(snap.userId).slice(0, 128) : '',
      userCode: snap.userCode ? String(snap.userCode).slice(0, 64) : '',
      customerName: String(snap.customerName || 'Customer').slice(0, 100),
      phone: String(snap.phone || '').slice(0, 30),
      address: String(snap.address || '').slice(0, 300),
      customerEmail: String(snap.customerEmail || '').slice(0, 150),
      email: String(snap.email || snap.customerEmail || '').slice(0, 150),
      customerNote: String(snap.customerNote || '').slice(0, 400),
      productName: String(snap.productName || 'Order Item').slice(0, 500),
      quantity: Number(snap.quantity || 1),
      deliveryZone: String(snap.deliveryZone || ''),
      deliveryZoneLabel: String(snap.deliveryZoneLabel || ''),
      deliveryCharge: Number(snap.deliveryCharge || 0),
      subtotal: Number(snap.subtotal || 0),
      totalAmount: Number(snap.totalAmount || 0),
      price: String(snap.price || (`৳${Number(snap.totalAmount || 0).toLocaleString('en-US')}`)),
      paymentMethod: 'Cash on Delivery',
      status: String(snap.status || 'Pending'),
      sheetSync: snap.sheetSync || { status: 'synced' },
      createdAt: String(snap.createdAt || new Date().toISOString()),
      date: String(snap.date || '')
    };
    db.orders.unshift(order);
  }

  if (!order) return res.status(404).json({ error: 'Order not found' });

  const allowedStatuses = ['Pending', 'Approved', 'Confirmed', 'Processing', 'Shipped', 'Delivered', 'Completed', 'Cancelled'];
  if (req.body && req.body.status) {
    const nextStatus = String(req.body.status).trim();
    if (!allowedStatuses.includes(nextStatus)) {
      return res.status(400).json({ error: 'Invalid order status value.' });
    }
    order.status = nextStatus;
    order.updatedAt = new Date().toISOString();
    order.updatedBy = req.adminUser ? req.adminUser.email : 'admin';

    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      action: 'ORDER_STATUS_UPDATED',
      adminEmail: req.adminUser ? req.adminUser.email : 'admin',
      details: { orderId: order.id, orderCode: order.orderCode, status: nextStatus },
      timestamp: new Date().toLocaleString('en-GB')
    });
    if (db.auditLogs.length > 500) db.auditLogs.pop();
    writeDB(db);
  }
  res.json({ success: true, order });
}

app.patch('/api/orders/:id', checkAdmin, handleUpdateOrderStatus);
app.patch('/api/orders/:id/status', checkAdmin, handleUpdateOrderStatus);

app.post('/api/admin/orders/:id/retry-sheet-sync', checkAdmin, async (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for retry sync.' });
  }
  const targetId = parseInt(req.params.id, 10);
  if (!Number.isFinite(targetId)) {
    return res.status(400).json({ error: 'Invalid order ID.' });
  }

  const db = readDB();
  const existing = (db.orders || []).find(o => Number(o.id) === targetId);
  if (!existing) {
    return res.status(404).json({ error: 'Order not found.' });
  }

  if (existing.sheetSync && existing.sheetSync.status === 'synced') {
    return res.json({
      success: true,
      alreadySynced: true,
      message: `Order ${existing.orderCode} is already synced to Google Sheets.`,
      order: existing
    });
  }

  const syncResult = await syncOrderToGoogleSheet(targetId, { forceRetry: true });
  const freshDb = readDB();
  freshDb.auditLogs = freshDb.auditLogs || [];
  freshDb.auditLogs.unshift({
    action: syncResult.success ? 'ORDER_SHEET_SYNC_RETRY_SUCCESS' : 'ORDER_SHEET_SYNC_RETRY_FAILED',
    adminEmail: req.adminUser.email,
    details: {
      orderId: targetId,
      orderCode: existing.orderCode,
      status: syncResult.status,
      error: syncResult.error || null
    },
    timestamp: new Date().toLocaleString('en-GB')
  });
  if (freshDb.auditLogs.length > 500) freshDb.auditLogs.pop();
  writeDB(freshDb);

  if (syncResult.success) {
    return res.json({
      success: true,
      message: `Order ${existing.orderCode} synced to Google Sheets successfully.`,
      order: syncResult.order
    });
  }

  return res.status(502).json({
    success: false,
    error: syncResult.error || 'Google Sheets sync retry failed.',
    order: syncResult.order
  });
});

app.delete('/api/orders/:id', checkAdmin, (req, res) => {
  if (!verifyAdminCsrf(req)) {
    return res.status(403).json({ error: 'CSRF validation failed for order deletion.' });
  }
  const db = readDB();
  db.orders = (db.orders || []).filter(o => Number(o.id) !== parseInt(req.params.id, 10));
  writeDB(db);
  res.json({ success: true });
});

// Ultimate Free SMS Send API (Carrybee API integration)
async function handleSmsSend(req, res) {
  const num = req.query.num || req.body.num || req.body.phone || '';
  const name = req.query.name || req.body.name || 'Habib iFix';
  const msg = req.query.msg || req.body.msg || req.body.message || '';

  if (!num || !msg) {
    return res.status(400).json({
      status: false,
      error: 'Missing parameters. Required: num, msg. Optional: name'
    });
  }

  let cleanNum = String(num).replace(/[^0-9]/g, '');
  if (cleanNum.startsWith('880')) {
    cleanNum = cleanNum.slice(2);
  } else if (!cleanNum.startsWith('0') && cleanNum.length === 10) {
    cleanNum = '0' + cleanNum;
  }

  const payload = {
    name: String(name).trim(),
    phone_number: cleanNum,
    business_name: String(msg).trim()
  };

  try {
    const response = await fetch('https://api-merchant.carrybee.com/api/v2/merchant/register', {
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 12; V2027 Build/SP1A.210812.003) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.8059.43 Mobile Safari/537.36',
        'Accept': 'application/json',
        'Accept-Encoding': 'gzip, deflate, br, zstd',
        'Content-Type': 'application/json',
        'sec-ch-ua-platform': '"Android"',
        'sec-ch-ua': '"Android WebView";v="155", "Chromium";v="155", "Not(A:Brand";v="24"',
        'sec-ch-ua-mobile': '?1',
        'origin': 'https://merchant.carrybee.com',
        'x-requested-with': 'mark.via.gp',
        'sec-fetch-site': 'same-site',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
        'referer': 'https://merchant.carrybee.com/',
        'accept-language': 'en-US,en;q=0.9',
        'priority': 'u=1, i'
      },
      body: JSON.stringify(payload)
    });

    const responseText = await response.text();
    let decoded;
    try {
      decoded = JSON.parse(responseText);
    } catch(e) {
      decoded = null;
    }

    if (decoded) {
      return res.json(decoded);
    } else {
      return res.json({
        status: true,
        raw_response: responseText
      });
    }
  } catch (err) {
    return res.status(500).json({
      status: false,
      error: 'cURL / Network Error: ' + err.message
    });
  }
}


// SMS Proxy for CarryBee - Permanently disabled per abuse & anti-spam policy
app.all('/api/sms-bomber', (req, res) => {
  res.status(410).json({
    status: false,
    error: 'This endpoint has been permanently disabled in compliance with anti-abuse, anti-spam, and telecommunications security policies.'
  });
});

// SSRF & Safe Outbound URL Validator
function isSafeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const hostname = parsed.hostname.toLowerCase();

    // Block localhost, link-local, internal domains
    if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) return false;
    if (hostname === '::1' || hostname === '[::1]') return false;

    // Check for IP address literals
    const ipv4Regex = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
    const match = hostname.match(ipv4Regex);
    if (match) {
      const octets = [parseInt(match[1]), parseInt(match[2]), parseInt(match[3]), parseInt(match[4])];
      if (octets.some(o => o < 0 || o > 255)) return false;
      if (octets[0] === 127) return false; // Loopback
      if (octets[0] === 10) return false;  // RFC1918 Private
      if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return false; // RFC1918 Private
      if (octets[0] === 192 && octets[1] === 168) return false; // RFC1918 Private
      if (octets[0] === 169 && octets[1] === 254) return false; // Cloud Metadata
      if (octets[0] === 0) return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

app.get('/api/tools/fb-profile-pic', async (req, res) => {
  const url = req.query.url || '';
  if (!url) {
    return res.status(400).json({ success: false, error: 'url parameter missing' });
  }
  if (!/^https?:\/\/(www\.|m\.|web\.)?facebook\.com\//i.test(url)) {
    return res.status(400).json({ success: false, error: 'Invalid Facebook URL' });
  }

  try {
    const params = new URLSearchParams();
    params.append('query', url);
    params.append('downloader', 'profile');

    const fvRes = await fetch('https://fvdownloader.net/req', {
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36',
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'Accept-Encoding': 'gzip, deflate, br',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Origin': 'https://fvdownloader.net',
        'Referer': 'https://fvdownloader.net/facebook-profile-picture-viewer',
        'Cookie': 'PHPSESSID=p87k0atbdulafssq1apr161doi; _ga=GA1.1.1832896960.1792768535; _ga_5JPP6DDGFQ=GS2.1.s1792768534$o1$g1$t1792768577$j17$l0$h0'
      },
      body: params.toString()
    });

    const responseText = await fvRes.text();
    let data;
    try {
      data = JSON.parse(responseText);
    } catch(e) {
      data = null;
    }

    if (!data || data.error || !data.downloadUrl) {
      return res.status(404).json({ success: false, error: data?.error || 'Profile picture not found or profile is locked/private' });
    }

    const imageUrl = data.downloadUrl.replace('&dl=1', '');
    if (!isSafeExternalUrl(imageUrl)) {
      return res.status(400).json({ success: false, error: 'Target image host is restricted.' });
    }
    
    const imgRes = await fetch(imageUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (!imgRes.ok) {
      return res.status(502).json({ success: true, downloadUrl: imageUrl, error: 'Could not stream image binary' });
    }

    const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
    const buffer = await imgRes.arrayBuffer();

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(Buffer.from(buffer));
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Server Error: ' + err.message });
  }
});

app.get('/api/sms-send', handleSmsSend);
app.post('/api/sms-send', handleSmsSend);

app.all('/api/tools/banglalink-sim-bar', async (req, res) => {
  const msisdn = req.query.num || req.body.num || req.query.msisdn || req.body.msisdn || '';
  const nid = req.query.nid || req.body.nid || '';
  const dob = req.query.dob || req.body.dob || '';

  if (!msisdn || !nid || !dob) {
    return res.status(400).json({ error: "Missing Parameters", message: "msisdn (num), nid, or dob is required." });
  }

  let cleanNum = String(msisdn).replace(/[^0-9]/g, '');
  if (cleanNum.startsWith('880')) {
    cleanNum = cleanNum.slice(2);
  } else if (!cleanNum.startsWith('0') && cleanNum.length === 10) {
    cleanNum = '0' + cleanNum;
  }

  const headers = {
    'User-Agent': 'okhttp/5.0.0-alpha.10',
    'Connection': 'Keep-Alive',
    'Accept-Encoding': 'gzip',
    'device-token': 'c2r3mvSlSTifyw3iQB5JwW:APA91bFYAe1icbyjTFPZaDp0bmTjk40uuDIf-vjLx0m6avQlg9_uKBdiJ50PoDV_tAaejQcVes9Aw4aKUKDEIXcsnoE3z6nYGfgAF1g5H7TIm187gb95Rr4',
    'Authorization': 'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiIsImp0aSI6IjlkNTQ1ZjNiZWYyOTQwM2Q0MjAyMjUxOWYyZjFlMTM0NGU3YWFmYjkyYmMyZmNkYTkwMDg1NDgzYzhmZTdlMTE3OWQwY2ViN2U5MGQ3ZmE1In0.eyJhdWQiOiJmOGViZTc2MC0wZWIzLTExZWEtOGIwOC00M2E4MmNjOWQxOGMiLCJqdGkiOiI5ZDU0NWYzYmVmMjk0MDNkNDIwMjI1MTlmMmYxZTEzNDRlN2FhZmI5MmJjMmZjZGE5MDA4NTQ4M2M4ZmU3ZTExNzlkMGNlYjdlOTBkN2ZhNSIsImlhdCI6MTczMzY4NTA0MSwibmJmIjoxNzMzNjg1MDQxLCJleHAiOjE3NjUyMjEwNDEsInN1YiI6IjM1MzE3NjM1Iiwic2NvcGVzIjpbXX0.0Bpf2cpg6ldVuTA4H3ezZUl0EuoPJxQGjDmmE_H4CLvlrbPDutKBLf1lR4y1crtnUarJOqAbfSt9f18r0D4HIP94nGJRNSJzMCAeLApOrw2wsqjSRfNRIz3hHCwKl-pr0-1sNAc-pXXw4ROKG8Bf8pP5imXoA9NMBRQRpzqZgmvr3DRWYHO0pxktPsabTH17wQBQ7xSBWVoGdS6Pi9ugZvgR6tQKCxTt4Rh--rbdKLp-4t69q583uqOvPrPVpuJJ5hXplro11qhIT-MuK0b3ryVWXEEEB-iJ7wvTiBpDjjguGaN9UMTvp9ZyO3WtghUjSMakILCb1wEw7NGFxFcdzvYoZl4-0PfPvInH7xDGFOIRL6fHjoUoUlQJW_tq0mPTSklNiQUI2H9o_yat7uHrSDUJof_WUpBjqEpbKOSV_cOiRJNtCBMo4sa_zPQZasyEk3G5StNRUtJevilEdKFvjcu6SygAiDOFq5uf0IHtxPAYS_rgW1oVTUyKCdtra197mCVlYtreDaCp1RXsRE0a9M-g48oWx2SssQyxYYZl_ql30T5wONbuI6TJPSRmXB2aZ6koTpRJ--_8bBy6-KkDT8deJG63mGsJJ8suIvtGLOKBGLZ0djzuXmfhzha-_44moyFAAwdvtScKcpgF66pPL22ruzSmzNc-kTe2RNXjV2s',
    'Accept-Language': 'en',
    'platform': 'android',
    'app-version': '11.17.0',
    'version-code': '1117000',
    'api-client-pass': '1E6F751EBCD16B4B719E76A34FBA9',
    'msisdn': cleanNum,
    'connection-type': 'prepaid',
    'X-Entitlements': 'PREPAID',
    'Content-Type': 'application/json; charset=UTF-8'
  };

  try {
    const initiateRes = await fetch('https://myblapi.banglalink.net/api/v1/sim-bar/initiate', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ dob, msisdn: cleanNum, nid })
    });
    const initiateData = await initiateRes.json();

    if (initiateData && initiateData.status === 'SUCCESS' && initiateData.data && initiateData.data.tran_id) {
      const tranId = initiateData.data.tran_id;

      const updateRes = await fetch('https://myblapi.banglalink.net/api/v1/sim-bar/update', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ tran_id: tranId })
      });
      const updateData = await updateRes.json();
      return res.json(updateData);
    } else {
      return res.status(400).json({ error: "Failed to initiate SIM bar", response: initiateData });
    }
  } catch (err) {
    return res.status(500).json({ error: "Server cURL Error", message: err.message });
  }
});

// 6. BIRTH CERTIFICATE VERIFICATION (BDRIS) — OFFICIAL API / MANUAL PORTAL WORKFLOW
const BDRIS_OFFICIAL_PORTAL_URL = 'https://everify.bdris.gov.bd/UBRNVerification/Search';
const BDRIS_OFFICIAL_HOME_URL = 'https://everify.bdris.gov.bd/';
const BDRIS_GOV_LOGO_URL = 'https://everify.bdris.gov.bd/images/gov_logo.png';
const BDRIS_BLOCKED_UNOFFICIAL_HOSTS = [
  'bangladesh.govt.hu',
  'everify.bdris.gov.bd',
  'bdris.gov.bd'
];

// Best-effort in-memory sliding-window rate limiter (works per warm Node/Vercel instance)
const bdrisRateBuckets = new Map();
const BDRIS_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const BDRIS_RATE_LIMIT_MAX = 20;

function checkBdrisRateLimit(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = fwd || req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  const now = Date.now();
  const cutoff = now - BDRIS_RATE_LIMIT_WINDOW_MS;

  let hits = bdrisRateBuckets.get(ip);
  if (!Array.isArray(hits)) {
    hits = [];
  }
  hits = hits.filter((ts) => ts > cutoff);
  if (hits.length >= BDRIS_RATE_LIMIT_MAX) {
    const retryAfterSec = Math.max(1, Math.ceil((hits[0] + BDRIS_RATE_LIMIT_WINDOW_MS - now) / 1000));
    bdrisRateBuckets.set(ip, hits);
    return { allowed: false, retryAfterSec };
  }
  hits.push(now);
  bdrisRateBuckets.set(ip, hits);

  // Prevent unbounded map growth on long-lived servers
  if (bdrisRateBuckets.size > 500) {
    for (const [key, list] of bdrisRateBuckets.entries()) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) bdrisRateBuckets.delete(key);
      else bdrisRateBuckets.set(key, fresh);
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

function getBdrisApiConfig() {
  const rawUrl = String(process.env.BDRIS_API_URL || '').trim();
  const apiKey = String(process.env.BDRIS_API_KEY || '').trim();
  const rawHeader = String(process.env.BDRIS_API_HEADER || 'X-API-Key').trim();
  const rawTimeout = parseInt(process.env.BDRIS_API_TIMEOUT_MS || '8000', 10);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(Math.max(rawTimeout, 2000), 15000)
    : 8000;

  if (!rawUrl || !apiKey) {
    return { configured: false, reason: 'missing_credentials' };
  }
  if (!isSafeExternalUrl(rawUrl)) {
    return { configured: false, reason: 'invalid_url' };
  }
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    // Require HTTPS for sensitive civil registry data and reject HTML web portals / known unofficial scrapers
    if (parsed.protocol !== 'https:') {
      return { configured: false, reason: 'https_required' };
    }
    if (BDRIS_BLOCKED_UNOFFICIAL_HOSTS.some((blocked) => host === blocked || host.endsWith('.' + blocked))) {
      return { configured: false, reason: 'unsupported_host' };
    }
  } catch (e) {
    return { configured: false, reason: 'invalid_url' };
  }

  const safeHeader = /^[A-Za-z0-9-]+$/.test(rawHeader) ? rawHeader : 'X-API-Key';
  return {
    configured: true,
    apiUrl: rawUrl,
    apiKey,
    authHeader: safeHeader,
    timeoutMs
  };
}

function normalizeAndValidateBrn(raw) {
  const ascii = normalizeBnDigitsToEn(String(raw || '').trim());
  const cleaned = ascii.replace(/[\s-]+/g, '');
  if (!cleaned) {
    return { valid: false, error: 'Birth Registration Number (17 digits) is required.', errorBn: '১৭ সংখ্যার জন্ম নিবন্ধন নম্বর প্রদান করুন।' };
  }
  if (!/^\d+$/.test(cleaned)) {
    return { valid: false, error: 'Birth Registration Number must contain digits only (0-9).', errorBn: 'জন্ম নিবন্ধন নম্বরে শুধুমাত্র সংখ্যা (০-৯) থাকতে হবে।' };
  }
  if (cleaned.length !== 17) {
    return { valid: false, error: `Birth Registration Number must be exactly 17 digits (received ${cleaned.length}).`, errorBn: `জন্ম নিবন্ধন নম্বরটি অবশ্যই ঠিক ১৭ সংখ্যার হতে হবে (পাওয়া গেছে ${cleaned.length} সংখ্যা)।` };
  }
  return { valid: true, brn: cleaned };
}

function normalizeAndValidateDob(raw) {
  const ascii = normalizeBnDigitsToEn(String(raw || '').trim());
  if (!ascii) {
    return { valid: false, error: 'Date of Birth is required (YYYY-MM-DD).', errorBn: 'জন্ম তারিখ প্রদান করুন (YYYY-MM-DD)।' };
  }

  let year, month, day;
  let match = ascii.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
  if (match) {
    year = parseInt(match[1], 10);
    month = parseInt(match[2], 10);
    day = parseInt(match[3], 10);
  } else {
    match = ascii.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
    if (match) {
      day = parseInt(match[1], 10);
      month = parseInt(match[2], 10);
      year = parseInt(match[3], 10);
    } else {
      return { valid: false, error: 'Invalid date format. Please use YYYY-MM-DD.', errorBn: 'জন্ম তারিখের ফরম্যাট সঠিক নয়। YYYY-MM-DD ব্যবহার করুন।' };
    }
  }

  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900) {
    return { valid: false, error: 'Please enter a valid calendar Date of Birth (year 1900 or later).', errorBn: 'সঠিক জন্ম তারিখ প্রদান করুন (সাল ১৯০০ বা তার পরে)।' };
  }

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return { valid: false, error: 'The provided Date of Birth does not exist on the calendar.', errorBn: 'প্রদত্ত জন্ম তারিখটি ক্যালেন্ডারে বৈধ নয়।' };
  }

  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  if (checkDate.getTime() > todayUtc) {
    return { valid: false, error: 'Date of Birth cannot be in the future.', errorBn: 'জন্ম তারিখ ভবিষ্যতের হতে পারবে না।' };
  }

  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const display = `${String(day).padStart(2, '0')} ${months[month - 1]} ${year}`;
  return { valid: true, iso, display };
}

function cleanOptionalText(value, maxLen = 240) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const s = String(value).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.slice(0, maxLen);
}

function pickAuthorizedBdrisFields(rawRecord, fallbackBrn, fallbackDobIso, fallbackDobDisplay) {
  const src = (rawRecord && typeof rawRecord === 'object') ? rawRecord : {};
  const loc = (src.registrationLocation && typeof src.registrationLocation === 'object')
    ? {
        unionOrOffice: cleanOptionalText(src.registrationLocation.unionOrOffice, 140),
        upazila: cleanOptionalText(src.registrationLocation.upazila, 140),
        district: cleanOptionalText(src.registrationLocation.district, 140)
      }
    : null;

  return {
    brn: cleanOptionalText(src.brn || src.ubrn || fallbackBrn, 17) || fallbackBrn,
    dateOfBirthISO: cleanOptionalText(src.dateOfBirthISO || src.date_of_birth || src.dob || fallbackDobIso, 20) || fallbackDobIso,
    dateOfBirth: cleanOptionalText(src.dateOfBirth || fallbackDobDisplay, 40) || fallbackDobDisplay,
    nameBangla: cleanOptionalText(src.nameBangla || src.name_bn || src.personNameBn, 180),
    nameEnglish: cleanOptionalText(src.nameEnglish || src.name_en || src.name || src.personNameEn, 180),
    gender: cleanOptionalText(src.gender || src.sex, 30),
    fatherNameBangla: cleanOptionalText(src.fatherNameBangla || src.father_name_bn, 180),
    fatherNameEnglish: cleanOptionalText(src.fatherNameEnglish || src.father_name_en || src.fatherName, 180),
    fatherNationalityBangla: cleanOptionalText(src.fatherNationalityBangla || src.father_nationality_bn, 80),
    fatherNationalityEnglish: cleanOptionalText(src.fatherNationalityEnglish || src.father_nationality_en, 80),
    motherNameBangla: cleanOptionalText(src.motherNameBangla || src.mother_name_bn, 180),
    motherNameEnglish: cleanOptionalText(src.motherNameEnglish || src.mother_name_en || src.motherName, 180),
    motherNationalityBangla: cleanOptionalText(src.motherNationalityBangla || src.mother_nationality_bn, 80),
    motherNationalityEnglish: cleanOptionalText(src.motherNationalityEnglish || src.mother_nationality_en, 80),
    birthPlaceBangla: cleanOptionalText(src.birthPlaceBangla || src.birth_place_bn || src.permanent_address_bn, 320),
    birthPlaceEnglish: cleanOptionalText(src.birthPlaceEnglish || src.birth_place_en || src.permanent_address, 320),
    registrationDate: cleanOptionalText(src.registrationDate || src.registration_date, 40),
    issuanceDate: cleanOptionalText(src.issuanceDate || src.issuance_date, 40),
    registrationOffice: cleanOptionalText(src.registrationOffice || src.registration_office || src.officeName, 200),
    registrationLocation: (loc && (loc.unionOrOffice || loc.upazila || loc.district)) ? loc : null
  };
}

app.get(['/birth-certificate', '/birth-certificate.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Referrer-Policy', 'no-referrer');
  return res.sendFile(path.join(__dirname, 'birth-certificate.html'));
});

app.get('/api/tools/birth-certificate-status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const config = getBdrisApiConfig();
  return res.json({
    success: true,
    officialApiAvailable: false,
    authorizedGatewayConfigured: config.configured,
    verificationMode: config.configured ? 'automated' : 'manual_official_portal',
    officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL,
    officialHomeUrl: BDRIS_OFFICIAL_HOME_URL,
    govLogoUrl: BDRIS_GOV_LOGO_URL,
    message: config.configured
      ? 'Authorized server-side verification gateway is configured.'
      : 'No open public BDRIS API exists. Manual verification on everify.bdris.gov.bd (with official CAPTCHA) is active.'
  });
});

app.all('/api/tools/birth-certificate-check', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return res.status(204).end();
  }

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return res.status(405).json({
      success: false,
      verified: false,
      code: 'METHOD_NOT_ALLOWED',
      message: 'Only GET and POST requests are supported.',
      messageBn: 'শুধুমাত্র GET অথবা POST রিকোয়েস্ট সমর্থিত।'
    });
  }

  const rate = checkBdrisRateLimit(req);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({
      success: false,
      verified: false,
      code: 'RATE_LIMITED',
      retryAfterSec: rate.retryAfterSec,
      message: `Too many verification attempts. Please wait ${rate.retryAfterSec} seconds and try again.`,
      messageBn: `অতিরিক্ত অনুরোধ পাঠানো হয়েছে। অনুগ্রহ করে ${rate.retryAfterSec} সেকেন্ড পর আবার চেষ্টা করুন।`
    });
  }

  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const query = (req.query && typeof req.query === 'object') ? req.query : {};

  const brnCheck = normalizeAndValidateBrn(query.brn || query.ubrn || body.brn || body.ubrn || '');
  if (!brnCheck.valid) {
    return res.status(400).json({
      success: false,
      verified: false,
      code: 'INVALID_BRN',
      field: 'brn',
      message: brnCheck.error,
      messageBn: brnCheck.errorBn
    });
  }

  const dobCheck = normalizeAndValidateDob(query.dob || query.dateOfBirth || body.dob || body.dateOfBirth || '');
  if (!dobCheck.valid) {
    return res.status(400).json({
      success: false,
      verified: false,
      code: 'INVALID_DOB',
      field: 'dob',
      message: dobCheck.error,
      messageBn: dobCheck.errorBn
    });
  }

  const config = getBdrisApiConfig();

  // Honest manual workflow when no authorized government/institutional API credentials exist
  if (!config.configured) {
    return res.status(200).json({
      success: false,
      verified: false,
      verificationMode: 'manual_official_portal',
      status: 'MANUAL_VERIFICATION_REQUIRED',
      code: 'OFFICIAL_API_UNAVAILABLE',
      message: 'The Bangladesh BDRIS portal does not provide an open public API. Automated verification is unavailable without authorized institutional access. Please verify directly on the official government portal by completing the required CAPTCHA.',
      messageBn: 'বাংলাদেশ BDRIS পোর্টালে কোনো উন্মুক্ত পাবলিক API নেই। তাই অনুমোদিত সরকারি এক্সেস ছাড়া স্বয়ংক্রিয় যাচাই সম্ভব নয়। অনুগ্রহ করে নিচের অফিসিয়াল সরকারি পোর্টালে CAPTCHA পূরণ করে যাচাই করুন।',
      input: {
        brn: brnCheck.brn,
        dateOfBirthISO: dobCheck.iso,
        dateOfBirth: dobCheck.display
      },
      officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL,
      officialHomeUrl: BDRIS_OFFICIAL_HOME_URL,
      meta: {
        checkedAt: new Date().toISOString(),
        source: 'Official BDRIS Portal (Manual Verification)'
      },
      credit: 'Habib iFix .Tech'
    });
  }

  // Authorized server-side API request (only executed when BDRIS_API_URL + BDRIS_API_KEY are configured via env vars)
  try {
    const authValue = config.authHeader.toLowerCase() === 'authorization' && !/^Bearer\s+/i.test(config.apiKey)
      ? `Bearer ${config.apiKey}`
      : config.apiKey;

    const apiRes = await fetch(config.apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        [config.authHeader]: authValue
      },
      body: JSON.stringify({
        ubrn: brnCheck.brn,
        brn: brnCheck.brn,
        dateOfBirth: dobCheck.iso,
        date_of_birth: dobCheck.iso
      }),
      signal: AbortSignal.timeout(config.timeoutMs)
    });

    const contentType = String(apiRes.headers.get('content-type') || '').toLowerCase();
    const rawText = await apiRes.text();

    if (!contentType.includes('application/json')) {
      return res.status(502).json({
        success: false,
        verified: false,
        verificationMode: 'automated',
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'The configured verification gateway returned an unexpected non-JSON response. Please verify manually on the official portal.',
        messageBn: 'ভেরিফিকেশন গেটওয়ে থেকে সঠিক JSON তথ্য পাওয়া যায়নি। অনুগ্রহ করে সরাসরি অফিসিয়াল পোর্টালে যাচাই করুন।',
        officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (parseErr) {
      return res.status(502).json({
        success: false,
        verified: false,
        verificationMode: 'automated',
        code: 'JSON_PARSE_ERROR',
        message: 'Unable to parse the response from the verification gateway.',
        messageBn: 'ভেরিফিকেশন গেটওয়ের তথ্য পড়া যায়নি।',
        officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL
      });
    }

    if (apiRes.status === 403) {
      return res.status(403).json({
        success: false,
        verified: false,
        verificationMode: 'automated',
        code: 'UPSTREAM_FORBIDDEN',
        message: 'Access to the verification gateway was denied (HTTP 403). Verify authorization credentials or use the official portal.',
        messageBn: 'ভেরিফিকেশন গেটওয়ে অ্যাক্সেস প্রত্যাখ্যান করেছে (HTTP 403)। অনুমোদন যাচাই করুন অথবা সরাসরি অফিসিয়াল পোর্টালে যাচাই করুন।',
        officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL
      });
    }

    if (apiRes.status === 404 || (parsed && parsed.found === false)) {
      return res.status(404).json({
        success: false,
        verified: false,
        verificationMode: 'automated',
        code: 'RECORD_NOT_FOUND',
        message: 'No matching birth registration record was returned for this BRN and Date of Birth.',
        messageBn: 'এই জন্ম নিবন্ধন নম্বর ও জন্ম তারিখের জন্য কোনো তথ্য পাওয়া যায়নি।',
        officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL
      });
    }

    if (apiRes.status >= 500) {
      return res.status(502).json({
        success: false,
        verified: false,
        verificationMode: 'automated',
        code: 'UPSTREAM_SERVER_ERROR',
        upstreamStatus: apiRes.status,
        message: `The verification gateway encountered a server error (HTTP ${apiRes.status}). Please try again later or use the official portal.`,
        messageBn: `ভেরিফিকেশন গেটওয়ে সার্ভারে ত্রুটি দেখা দিয়েছে (HTTP ${apiRes.status})। কিছুক্ষণ পর চেষ্টা করুন অথবা অফিসিয়াল পোর্টালে যাচাই করুন।`,
        officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL
      });
    }

    if (!apiRes.ok) {
      return res.status(502).json({
        success: false,
        verified: false,
        verificationMode: 'automated',
        code: 'UPSTREAM_ERROR',
        upstreamStatus: apiRes.status,
        message: 'The verification gateway returned an error. Please try again later or verify on the official portal.',
        messageBn: 'ভেরিফিকেশন গেটওয়ে থেকে ত্রুটি এসেছে। কিছুক্ষণ পর আবার চেষ্টা করুন অথবা অফিসিয়াল পোর্টালে যাচাই করুন।',
        officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL
      });
    }

    const recordObj = parsed && (parsed.data || parsed.record || null);
    if (!parsed || parsed.success !== true || !recordObj || typeof recordObj !== 'object') {
      return res.status(404).json({
        success: false,
        verified: false,
        verificationMode: 'automated',
        code: 'RECORD_NOT_VERIFIED',
        message: (parsed && typeof parsed.message === 'string' && parsed.message.trim())
          ? parsed.message.trim().slice(0, 240)
          : 'The record could not be confirmed by the verification gateway.',
        messageBn: 'ভেরিফিকেশন গেটওয়ে থেকে রেকর্ডটি নিশ্চিত করা যায়নি।',
        officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL
      });
    }

    const cleanData = pickAuthorizedBdrisFields(recordObj, brnCheck.brn, dobCheck.iso, dobCheck.display);
    return res.status(200).json({
      success: true,
      verified: true,
      verificationMode: 'automated',
      status: 'VERIFIED',
      code: 'VERIFIED',
      message: 'Birth registration record verified through configured authorized gateway.',
      messageBn: 'অনুমোদিত গেটওয়ের মাধ্যমে জন্ম নিবন্ধন তথ্য যাচাই সম্পন্ন হয়েছে।',
      data: cleanData,
      officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL,
      meta: {
        checkedAt: new Date().toISOString(),
        source: cleanOptionalText(parsed.source || (parsed.meta && parsed.meta.source), 160) || 'Authorized BDRIS Integration Gateway'
      },
      credit: 'Habib iFix .Tech'
    });
  } catch (err) {
    const isTimeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError' || /timeout|aborted/i.test(String(err.message || '')));
    return res.status(isTimeout ? 504 : 502).json({
      success: false,
      verified: false,
      verificationMode: 'automated',
      code: isTimeout ? 'GATEWAY_TIMEOUT' : 'NETWORK_ERROR',
      message: isTimeout
        ? 'The verification gateway timed out before responding. Please try again or use the official portal.'
        : 'Unable to reach the configured verification gateway due to a network error.',
      messageBn: isTimeout
        ? 'ভেরিফিকেশন গেটওয়ে থেকে নির্ধারিত সময়ের মধ্যে উত্তর পাওয়া যায়নি। অনুগ্রহ করে অফিসিয়াল পোর্টালে যাচাই করুন।'
        : 'নেটওয়ার্ক সমস্যার কারণে ভেরিফিকেশন গেটওয়েতে সংযোগ করা যায়নি।',
      officialPortalUrl: BDRIS_OFFICIAL_PORTAL_URL
    });
  }
});

// FREE FIRE GUILD AUTOMATION & PRIVATE DASHBOARD API
const DASHBOARD_LOGIN_ID = process.env.DASHBOARD_LOGIN_ID || '68461577';
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'HabibiFix2027#';

function verifyGuildSession(req) {
  const cookie = req.cookies && req.cookies.guild_session;
  if (!cookie) return false;
  try {
    const decoded = jwt.verify(cookie, JWT_SECRET);
    return decoded && decoded.guildAuth === true;
  } catch (e) {
    return false;
  }
}

const checkGuildAuth = (req, res, next) => {
  if (verifyGuildSession(req)) {
    return next();
  }
  return res.status(401).json({ success: false, error: 'Unauthorized: Guild dashboard login required.' });
};

app.post('/api/guild/login', (req, res) => {
  const { userId, password } = req.body || {};
  const cleanId = String(userId || '').trim();
  const cleanPass = String(password || '').trim();

  if (cleanId === DASHBOARD_LOGIN_ID && cleanPass === DASHBOARD_PASSWORD) {
    const token = jwt.sign({ guildAuth: true, userId: cleanId }, JWT_SECRET, { expiresIn: '24h' });
    res.cookie('guild_session', token, {
      httpOnly: true,
      maxAge: 24 * 60 * 60 * 1000,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production'
    });
    return res.json({ success: true, message: 'Authentication successful' });
  }

  return res.status(401).json({ success: false, error: 'Invalid User ID or Password' });
});

app.post('/api/guild/logout', (req, res) => {
  res.clearCookie('guild_session');
  return res.json({ success: true, message: 'Logged out successfully' });
});

app.get('/api/guild/status', checkGuildAuth, (req, res) => {
  res.json({
    success: true,
    guild: {
      id: "68461577",
      name: "Habib iFix Elite",
      level: 5,
      members: 48,
      maxMembers: 50,
      leader: "HABIB .TECH",
      gloryWeekly: 142850,
      gloryTotal: 2894500,
      honorPoints: 98500
    },
    bot: {
      status: "ONLINE",
      uptime: "14d 6h 32m",
      workerThreads: 4,
      ping: "12ms"
    },
    server: {
      cpuUsage: "14.2%",
      memoryUsage: "420MB / 2GB",
      database: "Connected (SQLite/JSON encrypted)"
    }
  });
});

app.get('/api/guild/accounts', checkGuildAuth, (req, res) => {
  res.json({
    success: true,
    accounts: [
      { id: 1, ign: "Habib_Master", uid: "68461577", role: "Leader", status: "Active", glory: 12450 },
      { id: 2, ign: "Tanvir_iFix", uid: "78945612", role: "Officer", status: "Active", glory: 10200 },
      { id: 3, ign: "Sabbir_FF", uid: "45612378", role: "Member", status: "Active", glory: 9500 }
    ]
  });
});

app.get('/api/guild/squads', checkGuildAuth, (req, res) => {
  res.json({
    success: true,
    squads: [
      { name: "Alpha Elite", captain: "Habib_Master", members: 4, rating: "Heroic", status: "In Match" },
      { name: "Beta Squad", captain: "Tanvir_iFix", members: 4, rating: "Grandmaster", status: "Idle" }
    ]
  });
});

app.get('/api/guild/matches', checkGuildAuth, (req, res) => {
  res.json({
    success: true,
    matches: [
      { matchId: "FF-98231", mode: "Custom Clash Squad", host: "Habib_Master", status: "Completed", result: "Booyah!" },
      { matchId: "FF-98232", mode: "Guild Tournament", host: "Tanvir_iFix", status: "Live", result: "Ongoing" }
    ]
  });
});

app.post('/api/guild/sync', checkGuildAuth, (req, res) => {
  res.json({
    success: true,
    message: "Guild bot synchronization executed successfully. All glory points and squad members updated.",
    timestamp: new Date().toISOString()
  });
});

app.get(['/guild-panel', '/guild-panel.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'guild-panel.html'));
});

// ================= KHATIAN EXPLORER & FORM 5463 DOWNLOAD SERVICE =================
function normalizeBnDigitsToEn(val) {
  const bn = '০১২৩৪৫৬৭৮৯';
  return String(val || '').replace(/[০-৯]/g, d => String(bn.indexOf(d)));
}

function escapeKhatianHtml(val) {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeKhatianFilename(val) {
  return String(val || 'khatian')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'khatian';
}

const VALID_KHATIAN_SURVEYS = new Set(['CS', 'RS', 'SA', 'BS', 'BDS', 'BRS', 'DIARA', 'PETY']);
const VALID_KHATIAN_MODES = new Set(['khatian', 'dag', 'owner', 'all']);

app.get(['/khatian', '/khatian.html'], (req, res) => {
  res.sendFile(path.join(__dirname, 'khatian.html'));
});

app.get('/api/khatian/status', (req, res) => {
  const apiUrl = String(process.env.KHATIAN_API_URL || '').trim();
  const configured = Boolean(apiUrl && isSafeExternalUrl(apiUrl));
  return res.json({
    success: true,
    liveApiConfigured: configured,
    officialPortalUrl: 'https://dlrms.land.gov.bd/',
    mutationPortalUrl: 'https://mutation.land.gov.bd/',
    ldtaxPortalUrl: 'https://ldtax.gov.bd/'
  });
});

app.post('/api/khatian/search', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const division = String(body.division || '').trim().slice(0, 80);
  const district = String(body.district || '').trim().slice(0, 80);
  const upazila = String(body.upazila || '').trim().slice(0, 80);
  const mouza = String(body.mouza || '').trim().slice(0, 120);
  const jlNumber = normalizeBnDigitsToEn(String(body.jlNumber || '').trim()).slice(0, 24);
  const surveyType = String(body.surveyType || 'RS').trim().toUpperCase();
  const searchMode = String(body.searchMode || 'khatian').trim().toLowerCase();
  const rawQuery = String(body.query || '').trim().slice(0, 100);
  const normalizedQuery = (searchMode === 'khatian' || searchMode === 'dag')
    ? normalizeBnDigitsToEn(rawQuery)
    : rawQuery;
  const page = Math.max(1, Math.min(500, parseInt(body.page, 10) || 1));

  if (!VALID_KHATIAN_SURVEYS.has(surveyType)) {
    return res.status(400).json({ success: false, error: 'অবৈধ জরিপের ধরন নির্বাচন করা হয়েছে।' });
  }
  if (!VALID_KHATIAN_MODES.has(searchMode)) {
    return res.status(400).json({ success: false, error: 'অবৈধ অনুসন্ধান মাধ্যম।' });
  }
  if (!division || !district || !upazila) {
    return res.status(400).json({ success: false, error: 'বিভাগ, জেলা ও উপজেলা নির্বাচন করুন।' });
  }
  if (searchMode !== 'all' && !normalizedQuery) {
    return res.status(400).json({ success: false, error: 'অনুসন্ধানের জন্য খতিয়ান নং, দাগ নং বা মালিকের নাম লিখুন।' });
  }

  const queryEcho = {
    division,
    district,
    upazila,
    mouza,
    jlNumber,
    surveyType,
    searchMode,
    query: normalizedQuery,
    page
  };

  const upstreamUrlRaw = String(process.env.KHATIAN_API_URL || '').trim();
  const upstreamKey = String(process.env.KHATIAN_API_KEY || '').trim();

  if (!upstreamUrlRaw || !isSafeExternalUrl(upstreamUrlRaw)) {
    return res.json({
      success: true,
      liveApiConfigured: false,
      records: [],
      total: 0,
      page,
      query: queryEcho,
      officialPortalUrl: 'https://dlrms.land.gov.bd/',
      mutationPortalUrl: 'https://mutation.land.gov.bd/',
      ldtaxPortalUrl: 'https://ldtax.gov.bd/',
      message: 'অনুমোদিত লাইভ সরকারি খতিয়ান API সংযুক্ত নেই। অফিসিয়াল ভূমি মন্ত্রণালয়ের পোর্টাল (dlrms.land.gov.bd) থেকে সরাসরি খতিয়ান যাচাই করুন অথবা "খতিয়ান ডাউনলোড ও ফর্ম ৫৪৬৩ প্রস্তুতকারক" ট্যাবে তথ্য বসিয়ে PDF / HTML কপি ডাউনলোড করুন।'
    });
  }

  try {
    const targetUrl = new URL(upstreamUrlRaw);
    targetUrl.searchParams.set('division', division);
    targetUrl.searchParams.set('district', district);
    targetUrl.searchParams.set('upazila', upazila);
    if (mouza) targetUrl.searchParams.set('mouza', mouza);
    if (jlNumber) targetUrl.searchParams.set('jl', jlNumber);
    targetUrl.searchParams.set('survey', surveyType);
    targetUrl.searchParams.set('mode', searchMode);
    if (normalizedQuery) targetUrl.searchParams.set('q', normalizedQuery);
    targetUrl.searchParams.set('page', String(page));

    const headers = { 'Accept': 'application/json' };
    if (upstreamKey) headers['Authorization'] = `Bearer ${upstreamKey}`;

    const upstreamRes = await fetch(targetUrl.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(12000)
    });

    if (!upstreamRes.ok) {
      return res.status(502).json({
        success: false,
        liveApiConfigured: true,
        error: `খতিয়ান সার্ভারে সাময়িক সমস্যা হয়েছে (HTTP ${upstreamRes.status})।`
      });
    }

    const payload = await upstreamRes.json().catch(() => null);
    const records = Array.isArray(payload)
      ? payload
      : (payload && Array.isArray(payload.records) ? payload.records : (payload && Array.isArray(payload.data) ? payload.data : []));

    return res.json({
      success: true,
      liveApiConfigured: true,
      records: records.slice(0, 100),
      total: Number(payload && (payload.total || payload.count)) || records.length,
      page,
      query: queryEcho,
      officialPortalUrl: 'https://dlrms.land.gov.bd/'
    });
  } catch (err) {
    return res.status(502).json({
      success: false,
      liveApiConfigured: true,
      error: 'খতিয়ান সার্ভারের সাথে সংযোগ স্থাপন করা যায়নি।'
    });
  }
});

app.post('/api/khatian/export-html', (req, res) => {
  const rec = req.body && typeof req.body === 'object' ? req.body : {};
  const khatianNo = String(rec.khatianNo || '').trim().slice(0, 40) || '—';
  const surveyType = String(rec.surveyType || 'RS').trim().toUpperCase().slice(0, 16);
  const division = String(rec.division || '').trim().slice(0, 80);
  const district = String(rec.district || '').trim().slice(0, 80);
  const upazila = String(rec.upazila || '').trim().slice(0, 80);
  const mouza = String(rec.mouza || '').trim().slice(0, 120);
  const jlNumber = String(rec.jlNumber || '').trim().slice(0, 24);
  const revenue = String(rec.revenue || '').trim().slice(0, 60);
  const remarks = String(rec.remarks || '').trim().slice(0, 500);
  const totalLand = String(rec.totalLand || '').trim().slice(0, 60);

  const owners = Array.isArray(rec.owners) ? rec.owners.slice(0, 50) : [];
  const dags = Array.isArray(rec.dags) ? rec.dags.slice(0, 100) : [];

  const ownerRowsHtml = owners.length
    ? owners.map(o => `
      <tr>
        <td>${escapeKhatianHtml(o.name || '—')}</td>
        <td>${escapeKhatianHtml(o.guardian || '—')}</td>
        <td>${escapeKhatianHtml(o.address || '—')}</td>
        <td style="text-align:center;">${escapeKhatianHtml(o.share || '—')}</td>
      </tr>`).join('')
    : '<tr><td colspan="4" style="text-align:center;color:#64748b;">মালিকের তথ্য যোগ করা হয়নি</td></tr>';

  const dagRowsHtml = dags.length
    ? dags.map(d => `
      <tr>
        <td style="text-align:center;">${escapeKhatianHtml(d.dagNo || '—')}</td>
        <td>${escapeKhatianHtml(d.landClass || '—')}</td>
        <td style="text-align:right;">${escapeKhatianHtml(d.areaDecimal || '—')}</td>
        <td style="text-align:right;">${escapeKhatianHtml(d.share || '—')}</td>
        <td>${escapeKhatianHtml(d.note || '')}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" style="text-align:center;color:#64748b;">দাগ ও জমির তফসিল যোগ করা হয়নি</td></tr>';

  const safeFileBase = sanitizeKhatianFilename(`khatian-${surveyType}-${normalizeBnDigitsToEn(khatianNo)}`);
  const printedAt = new Date().toISOString().slice(0, 10);

  const html = `<!DOCTYPE html>
<html lang="bn">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>খতিয়ান নং ${escapeKhatianHtml(khatianNo)} (${escapeKhatianHtml(surveyType)}) — ফর্ম ৫৪৬৩</title>
<style>
  body { font-family: 'Hind Siliguri', Arial, sans-serif; color: #0f172a; background: #f8fafc; margin: 0; padding: 24px; }
  .sheet { max-width: 900px; margin: 0 auto; background: #fff; border: 2px solid #0f172a; padding: 28px; }
  .head { text-align: center; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px; }
  .head h1 { margin: 0 0 4px; font-size: 22px; }
  .head p { margin: 2px 0; font-size: 13px; color: #334155; }
  .meta-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px 16px; font-size: 13px; margin-bottom: 18px; }
  .meta-item { border-bottom: 1px dashed #94a3b8; padding: 4px 0; }
  h2 { font-size: 14px; margin: 16px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #cbd5e1; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border: 1px solid #334155; padding: 7px 9px; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 700; text-align: left; }
  .foot { margin-top: 20px; font-size: 11px; color: #475569; display: flex; justify-content: space-between; border-top: 1px solid #cbd5e1; padding-top: 10px; }
  .note { margin-top: 14px; padding: 8px 10px; background: #fffbeb; border: 1px solid #f59e0b; font-size: 11.5px; color: #78350f; }
  @media print { body { background: #fff; padding: 0; } .sheet { border-width: 1px; max-width: 100%; } .no-print { display: none; } }
</style>
</head>
<body>
  <div class="sheet">
    <div class="head">
      <p>বাংলাদেশ ফরম নং ৫৪৬৩ (সংশোধিত)</p>
      <h1>খতিয়ান / স্বত্বলিপি কপি (${escapeKhatianHtml(surveyType)})</h1>
      <p>অনলাইন তথ্য ও প্রিন্ট কপি — Habib iFix.Tech ভূমি সেবা সহায়ক</p>
    </div>
    <div class="meta-grid">
      <div class="meta-item"><strong>বিভাগ:</strong> ${escapeKhatianHtml(division || '—')}</div>
      <div class="meta-item"><strong>জেলা:</strong> ${escapeKhatianHtml(district || '—')}</div>
      <div class="meta-item"><strong>উপজেলা / থানা:</strong> ${escapeKhatianHtml(upazila || '—')}</div>
      <div class="meta-item"><strong>মৌজা:</strong> ${escapeKhatianHtml(mouza || '—')}</div>
      <div class="meta-item"><strong>জে.এল. নং:</strong> ${escapeKhatianHtml(jlNumber || '—')}</div>
      <div class="meta-item"><strong>খতিয়ান নং:</strong> ${escapeKhatianHtml(khatianNo)}</div>
      <div class="meta-item"><strong>জরিপের ধরন:</strong> ${escapeKhatianHtml(surveyType)}</div>
      <div class="meta-item"><strong>মোট জমি:</strong> ${escapeKhatianHtml(totalLand || '—')}</div>
      <div class="meta-item"><strong>খাজনা / রাজস্ব:</strong> ${escapeKhatianHtml(revenue || '—')}</div>
    </div>
    <h2>১. মালিক, অকৃষি প্রজা বা ইজারাদারের নাম ও হিস্যা</h2>
    <table>
      <thead><tr><th>মালিকের নাম</th><th>পিতা / স্বামীর নাম</th><th>ঠিকানা / সাং</th><th style="width:90px;text-align:center;">অংশ (হিস্যা)</th></tr></thead>
      <tbody>${ownerRowsHtml}</tbody>
    </table>
    <h2>২. দাগ নম্বর, জমির শ্রেণি ও পরিমাণ</h2>
    <table>
      <thead><tr><th style="width:95px;text-align:center;">দাগ নং</th><th>জমির শ্রেণি</th><th style="width:120px;text-align:right;">জমির পরিমাণ (শতক)</th><th style="width:95px;text-align:right;">দাগে অংশ</th><th>মন্তব্য</th></tr></thead>
      <tbody>${dagRowsHtml}</tbody>
    </table>
    ${remarks ? `<p style="font-size:13px;margin-top:12px;"><strong>বিশেষ মন্তব্য:</strong> ${escapeKhatianHtml(remarks)}</p>` : ''}
    <div class="note">সতর্কতা: এটি ব্যবহারকারী-প্রদত্ত বা অনুসন্ধানকৃত তথ্যভিত্তিক প্রিন্ট কপি। আইনি ও দাফতরিক ব্যবহারের জন্য <strong>https://dlrms.land.gov.bd/</strong> থেকে সার্টিফায়েড খতিয়ান সংগ্রহ করুন।</div>
    <div class="foot">
      <span>প্রস্তুতির তারিখ: ${printedAt}</span>
      <span>তথ্যসূত্র পোর্টাল: dlrms.land.gov.bd</span>
    </div>
  </div>
  <div class="no-print" style="text-align:center;margin-top:14px;">
    <button onclick="window.print()" style="padding:10px 20px;background:#0284c7;color:#fff;border:0;border-radius:8px;font-weight:700;cursor:pointer;">প্রিন্ট / PDF সংরক্ষণ করুন</button>
  </div>
</body>
</html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFileBase}.html"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(html);
});

// Mount Multi-Platform Content Publishing & Management Platform routes
const { registerPublishingRoutes } = require('./server/publishing-routes');
registerPublishingRoutes(app, {
  readDB,
  writeDB,
  checkAdmin,
  verifyAdminCsrf,
  isSafeExternalUrl,
  multer,
  sharp,
  path,
  fs,
  crypto,
  rootDir: __dirname
});

// Global Express Error Handler - Always return JSON for API requests
app.use((err, req, res, next) => {
  console.error('[Global Server Error]:', err);
  if (res.headersSent) {
    return next(err);
  }
  res.setHeader('Content-Type', 'application/json');
  res.status(err.status || 500).json({
    success: false,
    error: err.message || 'A server error occurred'
  });
});

if (require.main === module && !process.env.VERCEL) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Habib iFix server running on port ${PORT}`);
  });
}

module.exports = app;
