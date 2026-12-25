'use strict';

// Habib iFix - Multi-Platform Content Publishing & Management Routes
// Handles Website Blog, independent YouTube/Facebook/TikTok workflows,
// Centralized Media Library, Publishing History, Scheduled Posts, and Official OAuth 2.0.

const MAX_OAUTH_STATES = 200;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const VIEW_COOLDOWN_MS = 30 * 60 * 1000;
const MAX_VIEW_TRACK_KEYS = 5000;

const ALLOWED_PLATFORMS = ['youtube', 'facebook', 'tiktok'];
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);
const ALLOWED_VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov']);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

if (!globalThis.__publishingOAuthStates) {
  globalThis.__publishingOAuthStates = new Map();
}
if (!globalThis.__publishingViewCooldowns) {
  globalThis.__publishingViewCooldowns = new Map();
}

function getAppBaseUrl() {
  const raw = String(process.env.APP_URL || '').trim();
  if (!raw) return '';
  return raw.replace(/\/+$/, '');
}

function getTargetOrigin(appBaseUrl) {
  try {
    return new URL(appBaseUrl).origin;
  } catch (e) {
    return '';
  }
}

function isHttpsReq(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || proto.includes('https') || String(process.env.APP_URL || '').startsWith('https://'));
}

function safeJsonForHtml(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtmlText(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeSlug(raw, fallback = 'post') {
  const base = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120);
  return base || `${fallback}-${Date.now().toString(36)}`;
}

function isValidMediaUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return true;
  const val = rawUrl.trim();
  if (!val) return true;
  if (val.startsWith('/')) {
    return !val.startsWith('//') && !val.includes('\\');
  }
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch (e) {
    return false;
  }
}

function normalizeStringArray(input, maxItems = 30, maxLen = 60) {
  let arr = [];
  if (Array.isArray(input)) {
    arr = input;
  } else if (typeof input === 'string') {
    arr = input.split(',');
  }
  const seen = new Set();
  const result = [];
  for (const raw of arr) {
    const item = String(raw || '').trim().slice(0, maxLen);
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
    if (result.length >= maxItems) break;
  }
  return result;
}

function sanitizeRichHtml(input) {
  if (!input || typeof input !== 'string') return '';
  let html = input;

  // Remove dangerous block elements completely
  html = html.replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base|svg|math)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  html = html.replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base|svg|math)[^>]*\/?>/gi, '');

  // Strip inline event handlers
  html = html.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Strip style attributes containing dangerous constructs
  html = html.replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Sanitize href and src attributes against javascript:/data:/vbscript:
  html = html.replace(/\s+(href|src)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, attr, _full, dq, sq, uq) => {
    const val = String(dq !== undefined ? dq : (sq !== undefined ? sq : (uq || ''))).trim();
    const lower = val.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
    if (
      lower.startsWith('javascript:') ||
      lower.startsWith('vbscript:') ||
      lower.startsWith('data:text/html') ||
      lower.startsWith('data:image/svg+xml')
    ) {
      return ` ${attr}="#"`;
    }
    if (val.startsWith('/') && !val.startsWith('//')) {
      return ` ${attr}="${escapeHtmlText(val)}"`;
    }
    try {
      const parsed = new URL(val);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return ` ${attr}="${escapeHtmlText(parsed.href)}"`;
      }
    } catch (e) {
      if (!val.includes(':')) {
        return ` ${attr}="${escapeHtmlText(val)}"`;
      }
    }
    return ` ${attr}="#"`;
  });

  // Remove srcdoc and formaction
  html = html.replace(/\s+(srcdoc|formaction|xlink:href)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Allowlist safe tags; escape unexpected tags
  const allowedTags = new Set([
    'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'strong', 'b', 'em', 'i', 'u', 's', 'del', 'mark', 'small',
    'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
    'a', 'img', 'figure', 'figcaption', 'video', 'source',
    'div', 'span', 'table', 'thead', 'tbody', 'tr', 'th', 'td'
  ]);

  html = html.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (full, tagName, attrs) => {
    const lowerTag = tagName.toLowerCase();
    if (!allowedTags.has(lowerTag)) return '';
    const isClosing = full.startsWith('</');
    if (isClosing) return `</${lowerTag}>`;

    const safeAttrs = [];
    if (lowerTag === 'a') {
      const hrefMatch = attrs.match(/\shref\s*=\s*"([^"]*)"/i);
      if (hrefMatch) safeAttrs.push(`href="${hrefMatch[1]}"`);
      safeAttrs.push('target="_blank"');
      safeAttrs.push('rel="noopener noreferrer"');
    } else if (lowerTag === 'img') {
      const srcMatch = attrs.match(/\ssrc\s*=\s*"([^"]*)"/i);
      const altMatch = attrs.match(/\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (srcMatch) safeAttrs.push(`src="${srcMatch[1]}"`);
      safeAttrs.push(`alt="${escapeHtmlText(altMatch ? (altMatch[1] || altMatch[2] || '') : '')}"`);
      safeAttrs.push('loading="lazy"');
    } else if (lowerTag === 'video') {
      const srcMatch = attrs.match(/\ssrc\s*=\s*"([^"]*)"/i);
      if (srcMatch) safeAttrs.push(`src="${srcMatch[1]}"`);
      safeAttrs.push('controls');
      safeAttrs.push('preload="metadata"');
    } else if (lowerTag === 'source') {
      const srcMatch = attrs.match(/\ssrc\s*=\s*"([^"]*)"/i);
      const typeMatch = attrs.match(/\stype\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (srcMatch) safeAttrs.push(`src="${srcMatch[1]}"`);
      if (typeMatch) {
        const mime = String(typeMatch[1] || typeMatch[2] || '').toLowerCase();
        if (ALLOWED_VIDEO_MIMES.has(mime)) safeAttrs.push(`type="${mime}"`);
      }
    }
    return safeAttrs.length > 0 ? `<${lowerTag} ${safeAttrs.join(' ')}>` : `<${lowerTag}>`;
  });

  return html.trim();
}

function estimateReadingMinutes(htmlOrText) {
  const plain = String(htmlOrText || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return 1;
  const words = plain.split(' ').length;
  return Math.max(1, Math.round(words / 200));
}

function ensurePublishingCollections(db) {
  if (!Array.isArray(db.blogPosts)) db.blogPosts = [];
  if (!Array.isArray(db.socialPosts)) db.socialPosts = [];
  if (!Array.isArray(db.mediaLibrary)) db.mediaLibrary = [];
  if (!Array.isArray(db.socialConnections)) db.socialConnections = [];
  if (!Array.isArray(db.publishingHistory)) db.publishingHistory = [];
  if (!Array.isArray(db.scheduledPosts)) db.scheduledPosts = [];
  if (!Array.isArray(db.publishingOAuthTokens)) db.publishingOAuthTokens = [];
  if (!Array.isArray(db.posts)) db.posts = [];
  return db;
}

function normalizeLegacyPost(post) {
  const rawTitle = String(post.title || 'Habib iFix Update').trim();
  const contentText = String(post.content || post.body || post.summary || '').trim();
  const paragraphs = contentText
    ? contentText.split(/\n{2,}/).map(p => `<p>${escapeHtmlText(p).replace(/\n/g, '<br>')}</p>`).join('')
    : '<p></p>';
  const slug = sanitizeSlug(post.slug || `${rawTitle}-${post.id || 'legacy'}`, 'post');
  return {
    id: `legacy-${post.id}`,
    legacyId: post.id,
    isLegacy: true,
    title: rawTitle,
    slug,
    shortDescription: String(post.summary || contentText.replace(/<[^>]+>/g, '').slice(0, 180)).trim(),
    contentHtml: sanitizeRichHtml(post.contentHtml || paragraphs),
    featuredImage: isValidMediaUrl(post.image || post.featuredImage || '') ? String(post.image || post.featuredImage || '') : '',
    videoUrl: '',
    category: String(post.category || 'Repair Guide').trim(),
    tags: normalizeStringArray(post.tags || [], 12, 40),
    hashtags: normalizeStringArray(post.hashtags || [], 15, 40),
    seoTitle: rawTitle,
    seoDescription: String(post.summary || contentText.slice(0, 160)).trim(),
    status: 'published',
    views: Number(post.views || 0),
    readingMinutes: estimateReadingMinutes(contentText),
    publishedAt: post.createdAt || post.date || new Date().toISOString(),
    createdAt: post.createdAt || post.date || new Date().toISOString(),
    updatedAt: post.updatedAt || post.createdAt || post.date || new Date().toISOString(),
    authorName: String(post.author || 'Habib iFix Lab')
  };
}

function publicBlogProjection(post) {
  return {
    id: post.id,
    isLegacy: Boolean(post.isLegacy),
    title: post.title,
    slug: post.slug,
    shortDescription: post.shortDescription || '',
    contentHtml: post.contentHtml || '',
    featuredImage: post.featuredImage || '',
    videoUrl: post.videoUrl || '',
    category: post.category || 'General',
    tags: Array.isArray(post.tags) ? post.tags : [],
    hashtags: Array.isArray(post.hashtags) ? post.hashtags : [],
    seoTitle: post.seoTitle || post.title,
    seoDescription: post.seoDescription || post.shortDescription || '',
    status: post.status,
    views: Number(post.views || 0),
    readingMinutes: Number(post.readingMinutes || estimateReadingMinutes(post.contentHtml)),
    publishedAt: post.publishedAt || post.createdAt,
    createdAt: post.createdAt,
    updatedAt: post.updatedAt || post.createdAt,
    authorName: post.authorName || 'Habib iFix Editorial'
  };
}

function getPlatformConfig(platform) {
  const appBaseUrl = getAppBaseUrl();
  const redirectUri = appBaseUrl ? `${appBaseUrl}/api/publishing/oauth/${platform}/callback` : '';

  if (platform === 'youtube') {
    const clientId = String(process.env.YOUTUBE_CLIENT_ID || '').trim();
    const clientSecret = String(process.env.YOUTUBE_CLIENT_SECRET || '').trim();
    return {
      platform: 'youtube',
      displayName: 'YouTube',
      apiLabel: 'YouTube Data API v3',
      clientId,
      clientSecret,
      configured: Boolean(clientId && clientSecret && appBaseUrl),
      requiredEnvVars: ['APP_URL', 'YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'],
      scopes: [
        'https://www.googleapis.com/auth/youtube.upload',
        'https://www.googleapis.com/auth/youtube.readonly'
      ],
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      redirectUri
    };
  }

  if (platform === 'facebook') {
    const clientId = String(process.env.FACEBOOK_APP_ID || '').trim();
    const clientSecret = String(process.env.FACEBOOK_APP_SECRET || '').trim();
    const pageId = String(process.env.FACEBOOK_PAGE_ID || '').trim();
    return {
      platform: 'facebook',
      displayName: 'Facebook Page',
      apiLabel: 'Facebook Graph API v20.0',
      clientId,
      clientSecret,
      pageId,
      configured: Boolean(clientId && clientSecret && appBaseUrl),
      requiredEnvVars: ['APP_URL', 'FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET', 'FACEBOOK_PAGE_ID'],
      scopes: ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement'],
      authUrl: 'https://www.facebook.com/v20.0/dialog/oauth',
      tokenUrl: 'https://graph.facebook.com/v20.0/oauth/access_token',
      redirectUri
    };
  }

  if (platform === 'tiktok') {
    const clientKey = String(process.env.TIKTOK_CLIENT_KEY || '').trim();
    const clientSecret = String(process.env.TIKTOK_CLIENT_SECRET || '').trim();
    return {
      platform: 'tiktok',
      displayName: 'TikTok',
      apiLabel: 'TikTok Content Posting API v2',
      clientId: clientKey,
      clientSecret,
      configured: Boolean(clientKey && clientSecret && appBaseUrl),
      requiredEnvVars: ['APP_URL', 'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
      scopes: ['user.info.basic', 'video.publish'],
      authUrl: 'https://www.tiktok.com/v2/auth/authorize/',
      tokenUrl: 'https://open.tiktokapis.com/v2/oauth/token/',
      redirectUri
    };
  }

  return null;
}

function getPublicConnectionSummary(db, platform) {
  const cfg = getPlatformConfig(platform);
  const conn = (db.socialConnections || []).find(c => c.platform === platform);
  const tokenRec = (db.publishingOAuthTokens || []).find(t => t.platform === platform);
  const now = Date.now();
  const isExpired = Boolean(tokenRec && tokenRec.expiresAt && new Date(tokenRec.expiresAt).getTime() <= now);
  const hasValidToken = Boolean(tokenRec && tokenRec.accessToken && !isExpired);

  let status = 'disconnected';
  if (!cfg.configured) {
    status = 'not_configured';
  } else if (conn && conn.connected && hasValidToken) {
    status = 'connected';
  } else if (tokenRec && isExpired) {
    status = 'expired';
  } else if (conn && conn.lastError) {
    status = 'error';
  }

  return {
    platform: cfg.platform,
    displayName: cfg.displayName,
    apiLabel: cfg.apiLabel,
    configured: cfg.configured,
    connected: status === 'connected',
    status,
    requiredEnvVars: cfg.requiredEnvVars,
    redirectUri: cfg.redirectUri || `/api/publishing/oauth/${platform}/callback`,
    accountName: (conn && conn.accountName) || '',
    accountId: (conn && conn.accountId) || '',
    pageId: platform === 'facebook' ? ((conn && conn.pageId) || cfg.pageId || '') : '',
    connectedAt: (conn && conn.connectedAt) || null,
    expiresAt: (tokenRec && tokenRec.expiresAt) || null,
    lastError: (conn && conn.lastError) || '',
    updatedAt: (conn && conn.updatedAt) || null
  };
}

function pruneOAuthStates() {
  const map = globalThis.__publishingOAuthStates;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (!v || v.expiresAt <= now) map.delete(k);
  }
  while (map.size >= MAX_OAUTH_STATES) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

function renderOAuthPopupHtml(payload, targetOrigin) {
  const isSuccess = payload.type === 'OAUTH_AUTH_SUCCESS';
  const heading = isSuccess ? 'Account Connected' : 'Connection Failed';
  const detail = payload.error || (isSuccess ? `${escapeHtmlText(payload.platform || 'Platform')} connected successfully.` : 'Authorization could not be completed.');
  const safePayload = safeJsonForHtml(payload);
  const safeOrigin = safeJsonForHtml(targetOrigin || '');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtmlText(heading)} | Habib iFix Studio</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; max-width: 420px; width: 100%; padding: 28px; box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08); text-align: center; }
    .badge { display: inline-flex; width: 48px; height: 48px; align-items: center; justify-content: center; border-radius: 12px; font-weight: 800; font-size: 20px; margin-bottom: 14px; background: ${isSuccess ? '#fef9c3' : '#fee2e2'}; color: ${isSuccess ? '#0f172a' : '#dc2626'}; border: 1px solid ${isSuccess ? '#facc15' : '#fecaca'}; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    p { font-size: 14px; color: #475569; margin: 0 0 18px; line-height: 1.5; }
    button { background: #0f172a; color: #fff; border: 0; border-radius: 10px; padding: 10px 18px; font-weight: 700; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${isSuccess ? '✓' : '!'}</div>
    <h1>${escapeHtmlText(heading)}</h1>
    <p>${escapeHtmlText(detail)}</p>
    <button onclick="window.close()">Close Window</button>
  </div>
  <script>
    (function() {
      var payload = ${safePayload};
      var targetOrigin = ${safeOrigin};
      try {
        if (window.opener && targetOrigin) {
          window.opener.postMessage(payload, targetOrigin);
        } else if (window.opener) {
          window.opener.postMessage(payload, window.location.origin);
        }
      } catch (e) {}
      setTimeout(function() {
        try { window.close(); } catch (e) {}
      }, ${isSuccess ? '600' : '2200'});
    })();
  </script>
</body>
</html>`;
}

function appendHistory(db, entry) {
  ensurePublishingCollections(db);
  const record = {
    id: `hist_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    contentId: String(entry.contentId || ''),
    contentType: entry.contentType || 'social',
    platform: String(entry.platform || 'website'),
    title: String(entry.title || 'Untitled').slice(0, 200),
    status: entry.status || 'failed',
    publishDate: entry.publishDate || new Date().toISOString(),
    errorMessage: String(entry.errorMessage || '').slice(0, 500),
    externalUrl: isValidMediaUrl(entry.externalUrl || '') ? String(entry.externalUrl || '') : '',
    externalPostId: String(entry.externalPostId || ''),
    createdAt: new Date().toISOString()
  };
  db.publishingHistory.unshift(record);
  if (db.publishingHistory.length > 500) {
    db.publishingHistory = db.publishingHistory.slice(0, 500);
  }
  return record;
}

function syncScheduledPost(db, { contentId, contentType, platform, title, scheduledFor, status }) {
  ensurePublishingCollections(db);
  db.scheduledPosts = db.scheduledPosts.filter(s => !(s.contentId === contentId && s.platform === platform));
  if (status === 'scheduled' && scheduledFor) {
    const dt = new Date(scheduledFor);
    if (!Number.isNaN(dt.getTime())) {
      db.scheduledPosts.unshift({
        id: `sched_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        contentId,
        contentType,
        platform,
        title: String(title || 'Untitled').slice(0, 200),
        scheduledFor: dt.toISOString(),
        status: 'scheduled',
        updatedAt: new Date().toISOString()
      });
    }
  }
}

function registerPublishingRoutes(app, deps) {
  const {
    readDB,
    writeDB,
    checkAdmin,
    verifyAdminCsrf,
    multer,
    sharp,
    path,
    fs,
    crypto,
    rootDir
  } = deps;

  const mediaDir = path.join(rootDir, 'public', 'assets', 'media');

  function ensureAdminCsrf(req, res, next) {
    if (!verifyAdminCsrf(req)) {
      return res.status(403).json({
        success: false,
        error: 'Security check failed: Same-origin admin request header required.'
      });
    }
    return next();
  }

  function safeUnlinkMediaFile(relativePath) {
    if (!relativePath || !relativePath.startsWith('/public/assets/media/')) return;
    if (process.env.VERCEL) return;
    const base = path.basename(relativePath);
    if (!base || base === '.' || base === '..') return;
    const abs = path.join(mediaDir, base);
    if (!abs.startsWith(mediaDir + path.sep)) return;
    try {
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } catch (e) {
      console.warn('[Media Cleanup Warning]:', e.message);
    }
  }

  // =========================================================================
  // 1. PUBLIC WEBSITE BLOG ENDPOINTS (Published posts ONLY — zero drafts)
  // =========================================================================
  app.get('/api/blog/posts', (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const categoryFilter = String(req.query.category || '').trim().toLowerCase();
      const tagFilter = String(req.query.tag || '').trim().toLowerCase();
      const searchFilter = String(req.query.search || '').trim().toLowerCase();
      const slugFilter = String(req.query.slug || '').trim().toLowerCase();

      const modernPublished = db.blogPosts
        .filter(p => p && p.status === 'published')
        .map(publicBlogProjection);

      const legacyPublished = db.posts
        .filter(p => p && !db.blogPosts.some(bp => String(bp.legacyId) === String(p.id)))
        .map(normalizeLegacyPost)
        .map(publicBlogProjection);

      let combined = [...modernPublished, ...legacyPublished].sort((a, b) => {
        return new Date(b.publishedAt || b.createdAt || 0).getTime() - new Date(a.publishedAt || a.createdAt || 0).getTime();
      });

      const categoriesSet = new Set();
      const tagsSet = new Set();
      combined.forEach(p => {
        if (p.category) categoriesSet.add(p.category);
        (p.tags || []).forEach(t => tagsSet.add(t));
      });

      if (slugFilter) {
        combined = combined.filter(p => String(p.slug || '').toLowerCase() === slugFilter || String(p.id) === slugFilter);
      }
      if (categoryFilter && categoryFilter !== 'all') {
        combined = combined.filter(p => String(p.category || '').toLowerCase() === categoryFilter);
      }
      if (tagFilter) {
        combined = combined.filter(p =>
          (p.tags || []).some(t => t.toLowerCase() === tagFilter) ||
          (p.hashtags || []).some(h => h.replace(/^#/, '').toLowerCase() === tagFilter.replace(/^#/, ''))
        );
      }
      if (searchFilter) {
        combined = combined.filter(p => {
          const hay = [
            p.title,
            p.shortDescription,
            p.category,
            ...(p.tags || []),
            ...(p.hashtags || [])
          ].join(' ').toLowerCase();
          return hay.includes(searchFilter);
        });
      }

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        success: true,
        posts: combined,
        categories: Array.from(categoriesSet).sort(),
        tags: Array.from(tagsSet).sort().slice(0, 40),
        total: combined.length
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to load published blog articles.' });
    }
  });

  app.get('/api/blog/posts/:slugOrId', (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const needle = String(req.params.slugOrId || '').trim().toLowerCase();
      if (!needle) return res.status(400).json({ success: false, error: 'Missing article identifier.' });

      const modern = db.blogPosts.find(p =>
        p && p.status === 'published' && (String(p.slug || '').toLowerCase() === needle || String(p.id).toLowerCase() === needle)
      );
      if (modern) {
        return res.json({ success: true, post: publicBlogProjection(modern) });
      }

      const legacyMatch = db.posts
        .map(normalizeLegacyPost)
        .find(p => String(p.slug).toLowerCase() === needle || String(p.id).toLowerCase() === needle);
      if (legacyMatch) {
        return res.json({ success: true, post: publicBlogProjection(legacyMatch) });
      }

      return res.status(404).json({ success: false, error: 'Published article not found.' });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to load article.' });
    }
  });

  app.post('/api/blog/posts/:id/view', (req, res) => {
    try {
      const postId = String(req.params.id || '').trim();
      if (!postId) return res.status(400).json({ success: false, error: 'Missing post id.' });

      const ip = String(req.ip || req.headers['x-forwarded-for'] || 'local').split(',')[0].trim();
      const cooldownKey = `${ip}::${postId}`;
      const now = Date.now();
      const cooldownMap = globalThis.__publishingViewCooldowns;
      if (cooldownMap.size > MAX_VIEW_TRACK_KEYS) {
        for (const [k, exp] of cooldownMap.entries()) {
          if (exp <= now) cooldownMap.delete(k);
        }
        if (cooldownMap.size > MAX_VIEW_TRACK_KEYS) cooldownMap.clear();
      }

      const db = ensurePublishingCollections(readDB());
      const alreadyCounted = (cooldownMap.get(cooldownKey) || 0) > now;

      const modern = db.blogPosts.find(p => p && p.id === postId && p.status === 'published');
      if (modern) {
        if (!alreadyCounted) {
          modern.views = Number(modern.views || 0) + 1;
          writeDB(db);
          cooldownMap.set(cooldownKey, now + VIEW_COOLDOWN_MS);
        }
        return res.json({ success: true, views: Number(modern.views || 0), counted: !alreadyCounted });
      }

      if (postId.startsWith('legacy-')) {
        const rawId = postId.slice('legacy-'.length);
        const leg = db.posts.find(p => String(p.id) === rawId);
        if (leg) {
          if (!alreadyCounted) {
            leg.views = Number(leg.views || 0) + 1;
            writeDB(db);
            cooldownMap.set(cooldownKey, now + VIEW_COOLDOWN_MS);
          }
          return res.json({ success: true, views: Number(leg.views || 0), counted: !alreadyCounted });
        }
      }

      return res.status(404).json({ success: false, error: 'Published article not found.' });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to record article view.' });
    }
  });

  // =========================================================================
  // 2. ADMIN DASHBOARD STATS
  // =========================================================================
  app.get('/api/publishing/stats', checkAdmin, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const allBlog = db.blogPosts;
      const legacyCount = db.posts.filter(p => !allBlog.some(bp => String(bp.legacyId) === String(p.id))).length;
      const allSocial = db.socialPosts;

      const combinedItems = [
        ...allBlog.map(p => ({ platform: 'website', status: p.status, views: Number(p.views || 0) })),
        ...db.posts
          .filter(p => !allBlog.some(bp => String(bp.legacyId) === String(p.id)))
          .map(p => ({ platform: 'website', status: 'published', views: Number(p.views || 0) })),
        ...allSocial.map(p => ({ platform: p.platform, status: p.status, views: Number(p.views || 0) }))
      ];

      const stats = {
        totalPosts: combinedItems.length,
        publishedPosts: combinedItems.filter(i => i.status === 'published').length,
        draftPosts: combinedItems.filter(i => i.status === 'draft').length,
        scheduledPosts: combinedItems.filter(i => i.status === 'scheduled').length,
        failedPosts: combinedItems.filter(i => i.status === 'failed').length,
        totalViews: combinedItems.reduce((sum, i) => sum + i.views, 0),
        mediaCount: db.mediaLibrary.length,
        legacyBlogCount: legacyCount,
        byPlatform: {
          website: { total: 0, published: 0, draft: 0, scheduled: 0, failed: 0 },
          youtube: { total: 0, published: 0, draft: 0, scheduled: 0, failed: 0 },
          facebook: { total: 0, published: 0, draft: 0, scheduled: 0, failed: 0 },
          tiktok: { total: 0, published: 0, draft: 0, scheduled: 0, failed: 0 }
        },
        connections: ALLOWED_PLATFORMS.map(p => getPublicConnectionSummary(db, p)),
        recentPosts: [
          ...allBlog.map(p => ({
            id: p.id,
            title: p.title,
            platform: 'website',
            contentType: 'blog',
            status: p.status,
            thumbnail: p.featuredImage || '',
            views: Number(p.views || 0),
            updatedAt: p.updatedAt || p.createdAt
          })),
          ...allSocial.map(p => ({
            id: p.id,
            title: p.title || (p.caption || '').slice(0, 70) || `${p.platform} Post`,
            platform: p.platform,
            contentType: p.contentType || 'social',
            status: p.status,
            thumbnail: p.thumbnailUrl || p.imageUrl || '',
            views: Number(p.views || 0),
            updatedAt: p.updatedAt || p.createdAt
          }))
        ].sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()).slice(0, 8),
        recentHistory: db.publishingHistory.slice(0, 12)
      };

      combinedItems.forEach(item => {
        const bucket = stats.byPlatform[item.platform];
        if (!bucket) return;
        bucket.total += 1;
        if (bucket[item.status] !== undefined) bucket[item.status] += 1;
      });

      return res.json({ success: true, stats });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to compute publishing statistics.' });
    }
  });

  // =========================================================================
  // 3. ADMIN WEBSITE BLOG CRUD
  // =========================================================================
  app.get('/api/publishing/blog-posts', checkAdmin, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const modern = [...db.blogPosts].sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
      const legacy = db.posts
        .filter(p => !db.blogPosts.some(bp => String(bp.legacyId) === String(p.id)))
        .map(normalizeLegacyPost);
      return res.json({ success: true, posts: modern, legacyPosts: legacy });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to load blog posts.' });
    }
  });

  app.post('/api/publishing/blog-posts', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const body = req.body || {};
      const title = String(body.title || '').trim().slice(0, 200);
      if (!title) {
        return res.status(400).json({ success: false, error: 'Article title is required.' });
      }
      if (body.featuredImage && !isValidMediaUrl(body.featuredImage)) {
        return res.status(400).json({ success: false, error: 'Invalid featured image URL.' });
      }
      if (body.videoUrl && !isValidMediaUrl(body.videoUrl)) {
        return res.status(400).json({ success: false, error: 'Invalid video URL.' });
      }

      const rawStatus = String(body.status || 'draft').toLowerCase();
      const status = ['draft', 'published', 'scheduled'].includes(rawStatus) ? rawStatus : 'draft';
      const scheduledFor = body.scheduledFor ? new Date(body.scheduledFor) : null;
      const validSchedule = scheduledFor && !Number.isNaN(scheduledFor.getTime()) ? scheduledFor.toISOString() : null;

      let slug = sanitizeSlug(body.slug || title, 'article');
      if (db.blogPosts.some(p => p.slug === slug)) {
        slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
      }

      const contentHtml = sanitizeRichHtml(body.contentHtml || body.content || '');
      const now = new Date().toISOString();
      const post = {
        id: `blog_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        title,
        slug,
        shortDescription: String(body.shortDescription || '').trim().slice(0, 500),
        contentHtml,
        featuredImage: String(body.featuredImage || '').trim(),
        videoUrl: String(body.videoUrl || '').trim(),
        category: String(body.category || 'General').trim().slice(0, 80) || 'General',
        tags: normalizeStringArray(body.tags, 20, 40),
        hashtags: normalizeStringArray(body.hashtags, 20, 40),
        seoTitle: String(body.seoTitle || title).trim().slice(0, 180),
        seoDescription: String(body.seoDescription || body.shortDescription || '').trim().slice(0, 320),
        status,
        scheduledFor: status === 'scheduled' ? validSchedule : null,
        publishedAt: status === 'published' ? (body.publishedAt ? new Date(body.publishedAt).toISOString() : now) : null,
        views: 0,
        readingMinutes: estimateReadingMinutes(contentHtml),
        authorName: String(req.adminUser?.name || req.adminUser?.email || 'Habib iFix Admin').slice(0, 100),
        authorEmail: String(req.adminUser?.email || ''),
        createdAt: now,
        updatedAt: now
      };

      db.blogPosts.unshift(post);
      syncScheduledPost(db, {
        contentId: post.id,
        contentType: 'blog',
        platform: 'website',
        title: post.title,
        scheduledFor: post.scheduledFor,
        status: post.status
      });
      if (post.status === 'published') {
        appendHistory(db, {
          contentId: post.id,
          contentType: 'blog',
          platform: 'website',
          title: post.title,
          status: 'published',
          externalUrl: `/blog.html?post=${encodeURIComponent(post.slug)}`
        });
      }
      writeDB(db);
      return res.status(201).json({ success: true, post });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to create blog post.' });
    }
  });

  function updateBlogPostHandler(req, res) {
    try {
      const db = ensurePublishingCollections(readDB());
      const post = db.blogPosts.find(p => p.id === req.params.id);
      if (!post) {
        return res.status(404).json({ success: false, error: 'Blog post not found.' });
      }
      const body = req.body || {};
      if (body.featuredImage !== undefined && body.featuredImage && !isValidMediaUrl(body.featuredImage)) {
        return res.status(400).json({ success: false, error: 'Invalid featured image URL.' });
      }
      if (body.videoUrl !== undefined && body.videoUrl && !isValidMediaUrl(body.videoUrl)) {
        return res.status(400).json({ success: false, error: 'Invalid video URL.' });
      }

      if (body.title !== undefined) {
        const nextTitle = String(body.title).trim().slice(0, 200);
        if (!nextTitle) return res.status(400).json({ success: false, error: 'Article title cannot be empty.' });
        post.title = nextTitle;
      }
      if (body.slug !== undefined && String(body.slug).trim()) {
        let nextSlug = sanitizeSlug(body.slug, 'article');
        if (db.blogPosts.some(p => p.id !== post.id && p.slug === nextSlug)) {
          nextSlug = `${nextSlug}-${Date.now().toString(36).slice(-4)}`;
        }
        post.slug = nextSlug;
      }
      if (body.shortDescription !== undefined) post.shortDescription = String(body.shortDescription).trim().slice(0, 500);
      if (body.contentHtml !== undefined || body.content !== undefined) {
        post.contentHtml = sanitizeRichHtml(body.contentHtml !== undefined ? body.contentHtml : body.content);
        post.readingMinutes = estimateReadingMinutes(post.contentHtml);
      }
      if (body.featuredImage !== undefined) post.featuredImage = String(body.featuredImage || '').trim();
      if (body.videoUrl !== undefined) post.videoUrl = String(body.videoUrl || '').trim();
      if (body.category !== undefined) post.category = String(body.category || 'General').trim().slice(0, 80) || 'General';
      if (body.tags !== undefined) post.tags = normalizeStringArray(body.tags, 20, 40);
      if (body.hashtags !== undefined) post.hashtags = normalizeStringArray(body.hashtags, 20, 40);
      if (body.seoTitle !== undefined) post.seoTitle = String(body.seoTitle || post.title).trim().slice(0, 180);
      if (body.seoDescription !== undefined) post.seoDescription = String(body.seoDescription || post.shortDescription).trim().slice(0, 320);

      const prevStatus = post.status;
      if (body.status !== undefined) {
        const nextStatus = String(body.status).toLowerCase();
        if (['draft', 'published', 'scheduled'].includes(nextStatus)) {
          post.status = nextStatus;
        }
      }
      if (body.scheduledFor !== undefined) {
        const dt = body.scheduledFor ? new Date(body.scheduledFor) : null;
        post.scheduledFor = dt && !Number.isNaN(dt.getTime()) ? dt.toISOString() : null;
      }
      if (post.status === 'published' && prevStatus !== 'published') {
        post.publishedAt = new Date().toISOString();
        appendHistory(db, {
          contentId: post.id,
          contentType: 'blog',
          platform: 'website',
          title: post.title,
          status: 'published',
          externalUrl: `/blog.html?post=${encodeURIComponent(post.slug)}`
        });
      }
      post.updatedAt = new Date().toISOString();

      syncScheduledPost(db, {
        contentId: post.id,
        contentType: 'blog',
        platform: 'website',
        title: post.title,
        scheduledFor: post.scheduledFor,
        status: post.status
      });

      writeDB(db);
      return res.json({ success: true, post });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to update blog post.' });
    }
  }
  app.put('/api/publishing/blog-posts/:id', checkAdmin, ensureAdminCsrf, updateBlogPostHandler);
  app.patch('/api/publishing/blog-posts/:id', checkAdmin, ensureAdminCsrf, updateBlogPostHandler);

  app.post('/api/publishing/blog-posts/:id/publish', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const post = db.blogPosts.find(p => p.id === req.params.id);
      if (!post) return res.status(404).json({ success: false, error: 'Blog post not found.' });

      const now = new Date().toISOString();
      post.status = 'published';
      post.publishedAt = now;
      post.scheduledFor = null;
      post.updatedAt = now;

      syncScheduledPost(db, {
        contentId: post.id,
        contentType: 'blog',
        platform: 'website',
        title: post.title,
        scheduledFor: null,
        status: 'published'
      });

      const history = appendHistory(db, {
        contentId: post.id,
        contentType: 'blog',
        platform: 'website',
        title: post.title,
        status: 'published',
        externalUrl: `/blog.html?post=${encodeURIComponent(post.slug)}`
      });
      writeDB(db);
      return res.json({ success: true, post, history });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to publish blog post.' });
    }
  });

  app.post('/api/publishing/blog-posts/:id/duplicate', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const src = db.blogPosts.find(p => p.id === req.params.id);
      if (!src) return res.status(404).json({ success: false, error: 'Blog post not found.' });

      const now = new Date().toISOString();
      const copy = {
        ...src,
        id: `blog_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        title: `${src.title} (Copy)`.slice(0, 200),
        slug: sanitizeSlug(`${src.slug}-copy-${Date.now().toString(36).slice(-4)}`),
        status: 'draft',
        scheduledFor: null,
        publishedAt: null,
        views: 0,
        createdAt: now,
        updatedAt: now
      };
      db.blogPosts.unshift(copy);
      writeDB(db);
      return res.status(201).json({ success: true, post: copy });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to duplicate blog post.' });
    }
  });

  app.delete('/api/publishing/blog-posts/:id', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const before = db.blogPosts.length;
      db.blogPosts = db.blogPosts.filter(p => p.id !== req.params.id);
      if (db.blogPosts.length === before) {
        return res.status(404).json({ success: false, error: 'Blog post not found.' });
      }
      db.scheduledPosts = db.scheduledPosts.filter(s => s.contentId !== req.params.id);
      writeDB(db);
      return res.json({ success: true });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to delete blog post.' });
    }
  });

  // =========================================================================
  // 4. ADMIN INDEPENDENT SOCIAL MEDIA POSTS (YouTube / Facebook / TikTok)
  // =========================================================================
  app.get('/api/publishing/social-posts', checkAdmin, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const platform = String(req.query.platform || '').trim().toLowerCase();
      let items = [...db.socialPosts];
      if (platform && ALLOWED_PLATFORMS.includes(platform)) {
        items = items.filter(p => p.platform === platform);
      }
      items.sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
      return res.json({ success: true, posts: items });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to load social posts.' });
    }
  });

  app.post('/api/publishing/social-posts', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const body = req.body || {};
      const platform = String(body.platform || '').trim().toLowerCase();
      if (!ALLOWED_PLATFORMS.includes(platform)) {
        return res.status(400).json({ success: false, error: 'Platform must be youtube, facebook, or tiktok.' });
      }

      if (body.imageUrl && !isValidMediaUrl(body.imageUrl)) return res.status(400).json({ success: false, error: 'Invalid image URL.' });
      if (body.videoUrl && !isValidMediaUrl(body.videoUrl)) return res.status(400).json({ success: false, error: 'Invalid video URL.' });
      if (body.thumbnailUrl && !isValidMediaUrl(body.thumbnailUrl)) return res.status(400).json({ success: false, error: 'Invalid thumbnail URL.' });
      if (body.linkUrl && !isValidMediaUrl(body.linkUrl)) return res.status(400).json({ success: false, error: 'Invalid link URL.' });

      const title = String(body.title || '').trim().slice(0, 200);
      const caption = String(body.caption || body.description || '').trim().slice(0, 5000);
      if (!title && !caption) {
        return res.status(400).json({ success: false, error: 'Provide a title or caption for this post.' });
      }

      const rawStatus = String(body.status || 'draft').toLowerCase();
      const status = ['draft', 'scheduled'].includes(rawStatus) ? rawStatus : 'draft';
      const dt = body.scheduledFor ? new Date(body.scheduledFor) : null;
      const scheduledFor = status === 'scheduled' && dt && !Number.isNaN(dt.getTime()) ? dt.toISOString() : null;
      const now = new Date().toISOString();

      const post = {
        id: `soc_${platform}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
        platform,
        contentType: platform === 'youtube' ? 'video' : (platform === 'tiktok' ? 'short_video' : (body.videoUrl ? 'video' : (body.imageUrl ? 'image' : 'text'))),
        title,
        caption,
        description: String(body.description || caption).trim().slice(0, 5000),
        imageUrl: String(body.imageUrl || '').trim(),
        videoUrl: String(body.videoUrl || '').trim(),
        thumbnailUrl: String(body.thumbnailUrl || '').trim(),
        linkUrl: String(body.linkUrl || '').trim(),
        tags: normalizeStringArray(body.tags, 25, 45),
        hashtags: normalizeStringArray(body.hashtags, 25, 45),
        category: String(body.category || (platform === 'youtube' ? 'Video' : 'Social')).trim().slice(0, 80),
        visibility: ['public', 'unlisted', 'private', 'friends'].includes(String(body.visibility || '').toLowerCase())
          ? String(body.visibility).toLowerCase()
          : 'public',
        allowComments: body.allowComments !== false,
        allowDuet: body.allowDuet !== false,
        allowStitch: body.allowStitch !== false,
        status,
        scheduledFor,
        publishedAt: null,
        externalPostId: '',
        externalUrl: '',
        lastError: '',
        views: 0,
        createdAt: now,
        updatedAt: now
      };

      db.socialPosts.unshift(post);
      syncScheduledPost(db, {
        contentId: post.id,
        contentType: post.contentType,
        platform: post.platform,
        title: post.title || post.caption.slice(0, 70),
        scheduledFor: post.scheduledFor,
        status: post.status
      });
      writeDB(db);
      return res.status(201).json({ success: true, post });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to create social media post.' });
    }
  });

  app.put('/api/publishing/social-posts/:id', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const post = db.socialPosts.find(p => p.id === req.params.id);
      if (!post) return res.status(404).json({ success: false, error: 'Social post not found.' });

      const body = req.body || {};
      if (body.imageUrl && !isValidMediaUrl(body.imageUrl)) return res.status(400).json({ success: false, error: 'Invalid image URL.' });
      if (body.videoUrl && !isValidMediaUrl(body.videoUrl)) return res.status(400).json({ success: false, error: 'Invalid video URL.' });
      if (body.thumbnailUrl && !isValidMediaUrl(body.thumbnailUrl)) return res.status(400).json({ success: false, error: 'Invalid thumbnail URL.' });
      if (body.linkUrl && !isValidMediaUrl(body.linkUrl)) return res.status(400).json({ success: false, error: 'Invalid link URL.' });

      if (body.title !== undefined) post.title = String(body.title).trim().slice(0, 200);
      if (body.caption !== undefined) post.caption = String(body.caption).trim().slice(0, 5000);
      if (body.description !== undefined) post.description = String(body.description).trim().slice(0, 5000);
      if (body.imageUrl !== undefined) post.imageUrl = String(body.imageUrl || '').trim();
      if (body.videoUrl !== undefined) post.videoUrl = String(body.videoUrl || '').trim();
      if (body.thumbnailUrl !== undefined) post.thumbnailUrl = String(body.thumbnailUrl || '').trim();
      if (body.linkUrl !== undefined) post.linkUrl = String(body.linkUrl || '').trim();
      if (body.tags !== undefined) post.tags = normalizeStringArray(body.tags, 25, 45);
      if (body.hashtags !== undefined) post.hashtags = normalizeStringArray(body.hashtags, 25, 45);
      if (body.category !== undefined) post.category = String(body.category).trim().slice(0, 80);
      if (body.visibility !== undefined && ['public', 'unlisted', 'private', 'friends'].includes(String(body.visibility).toLowerCase())) {
        post.visibility = String(body.visibility).toLowerCase();
      }
      if (body.allowComments !== undefined) post.allowComments = Boolean(body.allowComments);
      if (body.allowDuet !== undefined) post.allowDuet = Boolean(body.allowDuet);
      if (body.allowStitch !== undefined) post.allowStitch = Boolean(body.allowStitch);

      if (body.status !== undefined && ['draft', 'scheduled'].includes(String(body.status).toLowerCase())) {
        post.status = String(body.status).toLowerCase();
      }
      if (body.scheduledFor !== undefined) {
        const dt = body.scheduledFor ? new Date(body.scheduledFor) : null;
        post.scheduledFor = dt && !Number.isNaN(dt.getTime()) ? dt.toISOString() : null;
      }
      post.updatedAt = new Date().toISOString();

      syncScheduledPost(db, {
        contentId: post.id,
        contentType: post.contentType,
        platform: post.platform,
        title: post.title || post.caption.slice(0, 70),
        scheduledFor: post.scheduledFor,
        status: post.status
      });
      writeDB(db);
      return res.json({ success: true, post });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to update social post.' });
    }
  });

  app.post('/api/publishing/social-posts/:id/duplicate', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const src = db.socialPosts.find(p => p.id === req.params.id);
      if (!src) return res.status(404).json({ success: false, error: 'Social post not found.' });
      const now = new Date().toISOString();
      const copy = {
        ...src,
        id: `soc_${src.platform}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
        title: src.title ? `${src.title} (Copy)`.slice(0, 200) : '',
        status: 'draft',
        scheduledFor: null,
        publishedAt: null,
        externalPostId: '',
        externalUrl: '',
        lastError: '',
        views: 0,
        createdAt: now,
        updatedAt: now
      };
      db.socialPosts.unshift(copy);
      writeDB(db);
      return res.status(201).json({ success: true, post: copy });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to duplicate social post.' });
    }
  });

  app.delete('/api/publishing/social-posts/:id', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const before = db.socialPosts.length;
      db.socialPosts = db.socialPosts.filter(p => p.id !== req.params.id);
      if (db.socialPosts.length === before) {
        return res.status(404).json({ success: false, error: 'Social post not found.' });
      }
      db.scheduledPosts = db.scheduledPosts.filter(s => s.contentId !== req.params.id);
      writeDB(db);
      return res.json({ success: true });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to delete social post.' });
    }
  });

  async function executeOfficialSocialPublish(db, post) {
    const cfg = getPlatformConfig(post.platform);
    const conn = getPublicConnectionSummary(db, post.platform);
    const tokenRec = db.publishingOAuthTokens.find(t => t.platform === post.platform);

    if (!cfg.configured) {
      return {
        ok: false,
        statusCode: 409,
        code: 'PLATFORM_NOT_CONFIGURED',
        error: `${cfg.displayName} API credentials are not configured on the server. Add ${cfg.requiredEnvVars.join(', ')} in environment settings.`
      };
    }
    if (conn.status === 'expired') {
      return {
        ok: false,
        statusCode: 409,
        code: 'TOKEN_EXPIRED',
        error: `${cfg.displayName} access token has expired. Reconnect your account from Connections before publishing.`
      };
    }
    if (!conn.connected || !tokenRec || !tokenRec.accessToken) {
      return {
        ok: false,
        statusCode: 409,
        code: 'PLATFORM_NOT_CONNECTED',
        error: `${cfg.displayName} account is not connected. Authorize via official OAuth in Connections first.`
      };
    }

    // Platform-specific official API publishing
    if (post.platform === 'facebook') {
      const pageId = tokenRec.pageId || cfg.pageId;
      const pageToken = tokenRec.pageAccessToken || tokenRec.accessToken;
      if (!pageId) {
        return {
          ok: false,
          statusCode: 409,
          code: 'PAGE_ID_MISSING',
          error: 'No Facebook Page ID is attached to this connection. Set FACEBOOK_PAGE_ID or reconnect with a managed Page.'
        };
      }

      const hashtagLine = (post.hashtags || []).map(h => (h.startsWith('#') ? h : `#${h}`)).join(' ');
      const message = [post.caption || post.description || post.title, hashtagLine].filter(Boolean).join('\n\n').trim();
      const params = new URLSearchParams();
      params.set('access_token', pageToken);
      if (message) params.set('message', message);

      let endpoint = `https://graph.facebook.com/v20.0/${encodeURIComponent(pageId)}/feed`;
      if (post.imageUrl && /^https?:\/\//i.test(post.imageUrl)) {
        endpoint = `https://graph.facebook.com/v20.0/${encodeURIComponent(pageId)}/photos`;
        params.set('url', post.imageUrl);
        if (message) params.set('caption', message);
      } else if (post.linkUrl && /^https?:\/\//i.test(post.linkUrl)) {
        params.set('link', post.linkUrl);
      }

      const fbRes = await fetch(endpoint, { method: 'POST', body: params });
      const fbJson = await fbRes.json().catch(() => ({}));
      if (!fbRes.ok || fbJson.error) {
        return {
          ok: false,
          statusCode: fbRes.status >= 400 && fbRes.status < 500 ? 400 : 502,
          code: 'FACEBOOK_API_ERROR',
          error: fbJson.error?.message || `Facebook Graph API returned HTTP ${fbRes.status}.`
        };
      }
      const postId = fbJson.post_id || fbJson.id || '';
      return {
        ok: true,
        externalPostId: String(postId),
        externalUrl: postId ? `https://www.facebook.com/${encodeURIComponent(String(postId))}` : 'https://www.facebook.com/'
      };
    }

    if (post.platform === 'youtube') {
      if (!post.videoUrl) {
        return {
          ok: false,
          statusCode: 400,
          code: 'VIDEO_REQUIRED',
          error: 'Attach a valid video file before publishing to YouTube.'
        };
      }
      // Resolve video binary from local media directory or fetchable HTTPS URL
      let videoBuffer = null;
      let mimeType = 'video/mp4';
      if (post.videoUrl.startsWith('/public/assets/media/') && !process.env.VERCEL) {
        const safeName = path.basename(post.videoUrl);
        const abs = path.join(mediaDir, safeName);
        if (abs.startsWith(mediaDir + path.sep) && fs.existsSync(abs)) {
          videoBuffer = fs.readFileSync(abs);
          const ext = path.extname(safeName).toLowerCase();
          if (ext === '.webm') mimeType = 'video/webm';
          else if (ext === '.mov') mimeType = 'video/quicktime';
        }
      } else if (/^https?:\/\//i.test(post.videoUrl)) {
        const dl = await fetch(post.videoUrl);
        if (!dl.ok) {
          return { ok: false, statusCode: 400, code: 'VIDEO_FETCH_FAILED', error: `Could not retrieve video URL (HTTP ${dl.status}).` };
        }
        const ab = await dl.arrayBuffer();
        videoBuffer = Buffer.from(ab);
        mimeType = dl.headers.get('content-type') || 'video/mp4';
      }
      if (!videoBuffer) {
        return { ok: false, statusCode: 400, code: 'VIDEO_UNAVAILABLE', error: 'Selected video file could not be read for YouTube upload.' };
      }

      const meta = {
        snippet: {
          title: (post.title || 'Habib iFix Video').slice(0, 100),
          description: [post.description || post.caption || '', (post.hashtags || []).map(h => h.startsWith('#') ? h : `#${h}`).join(' ')].filter(Boolean).join('\n\n').slice(0, 5000),
          tags: (post.tags || []).slice(0, 20),
          categoryId: '28'
        },
        status: {
          privacyStatus: ['public', 'unlisted', 'private'].includes(post.visibility) ? post.visibility : 'private'
        }
      };

      const initRes = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenRec.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(videoBuffer.length),
          'X-Upload-Content-Type': mimeType
        },
        body: JSON.stringify(meta)
      });
      if (!initRes.ok) {
        const errJson = await initRes.json().catch(() => ({}));
        return {
          ok: false,
          statusCode: 400,
          code: 'YOUTUBE_API_ERROR',
          error: errJson.error?.message || `YouTube upload init failed (HTTP ${initRes.status}).`
        };
      }
      const uploadUrl = initRes.headers.get('location');
      if (!uploadUrl) {
        return { ok: false, statusCode: 500, code: 'YOUTUBE_NO_UPLOAD_URL', error: 'YouTube did not return a resumable upload location.' };
      }

      const upRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType, 'Content-Length': String(videoBuffer.length) },
        body: videoBuffer
      });
      const upJson = await upRes.json().catch(() => ({}));
      if (!upRes.ok || !upJson.id) {
        return {
          ok: false,
          statusCode: 400,
          code: 'YOUTUBE_UPLOAD_FAILED',
          error: upJson.error?.message || `YouTube video transfer failed (HTTP ${upRes.status}).`
        };
      }
      return {
        ok: true,
        externalPostId: String(upJson.id),
        externalUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(String(upJson.id))}`
      };
    }

    if (post.platform === 'tiktok') {
      if (!post.videoUrl || !/^https?:\/\//i.test(post.videoUrl)) {
        return {
          ok: false,
          statusCode: 400,
          code: 'PUBLIC_VIDEO_URL_REQUIRED',
          error: 'TikTok Content Posting API PULL_FROM_URL requires a publicly accessible HTTPS video URL (upload via Firebase Storage).'
        };
      }
      const privacyMap = { public: 'PUBLIC_TO_EVERYONE', friends: 'MUTUAL_FOLLOW_FRIENDS', private: 'SELF_ONLY', unlisted: 'SELF_ONLY' };
      const titleText = [post.caption || post.title || '', (post.hashtags || []).map(h => h.startsWith('#') ? h : `#${h}`).join(' ')].filter(Boolean).join(' ').slice(0, 2200);
      const ttRes = await fetch('https://open.tiktokapis.com/v2/post/publish/video/init/', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenRec.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8'
        },
        body: JSON.stringify({
          post_info: {
            title: titleText,
            privacy_level: privacyMap[post.visibility] || 'SELF_ONLY',
            disable_comment: !post.allowComments,
            disable_duet: !post.allowDuet,
            disable_stitch: !post.allowStitch
          },
          source_info: {
            source: 'PULL_FROM_URL',
            video_url: post.videoUrl
          }
        })
      });
      const ttJson = await ttRes.json().catch(() => ({}));
      if (!ttRes.ok || (ttJson.error && ttJson.error.code && ttJson.error.code !== 'ok')) {
        return {
          ok: false,
          statusCode: 400,
          code: 'TIKTOK_API_ERROR',
          error: ttJson.error?.message || `TikTok API returned HTTP ${ttRes.status}.`
        };
      }
      return {
        ok: true,
        processing: true,
        externalPostId: String(ttJson.data?.publish_id || ''),
        externalUrl: 'https://www.tiktok.com/'
      };
    }

    return { ok: false, statusCode: 400, code: 'UNSUPPORTED_PLATFORM', error: 'Unsupported publishing platform.' };
  }

  app.post('/api/publishing/social-posts/:id/publish', checkAdmin, ensureAdminCsrf, async (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const post = db.socialPosts.find(p => p.id === req.params.id);
      if (!post) return res.status(404).json({ success: false, error: 'Social post not found.' });

      const result = await executeOfficialSocialPublish(db, post);
      const now = new Date().toISOString();

      if (!result.ok) {
        post.status = 'failed';
        post.lastError = result.error;
        post.updatedAt = now;
        const history = appendHistory(db, {
          contentId: post.id,
          contentType: post.contentType,
          platform: post.platform,
          title: post.title || post.caption.slice(0, 70),
          status: 'failed',
          errorMessage: result.error
        });
        writeDB(db);
        return res.status(result.statusCode || 409).json({
          success: false,
          code: result.code,
          error: result.error,
          post,
          history
        });
      }

      post.status = result.processing ? 'processing' : 'published';
      post.publishedAt = now;
      post.scheduledFor = null;
      post.lastError = '';
      post.externalPostId = result.externalPostId || '';
      post.externalUrl = result.externalUrl || '';
      post.updatedAt = now;

      syncScheduledPost(db, {
        contentId: post.id,
        contentType: post.contentType,
        platform: post.platform,
        title: post.title || post.caption.slice(0, 70),
        scheduledFor: null,
        status: post.status
      });

      const history = appendHistory(db, {
        contentId: post.id,
        contentType: post.contentType,
        platform: post.platform,
        title: post.title || post.caption.slice(0, 70),
        status: post.status,
        externalPostId: post.externalPostId,
        externalUrl: post.externalUrl
      });
      writeDB(db);
      return res.json({ success: true, post, history });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message || 'Social publishing request failed.' });
    }
  });

  // =========================================================================
  // 5. CENTRALIZED MEDIA LIBRARY
  // =========================================================================
  app.get('/api/publishing/media', checkAdmin, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const search = String(req.query.search || '').trim().toLowerCase();
      const type = String(req.query.type || '').trim().toLowerCase();
      let items = [...db.mediaLibrary];
      if (type === 'image' || type === 'video') {
        items = items.filter(m => m.mediaType === type);
      }
      if (search) {
        items = items.filter(m => `${m.fileName || ''} ${m.mimeType || ''}`.toLowerCase().includes(search));
      }
      items.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));
      return res.json({ success: true, media: items });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to load media library.' });
    }
  });

  const mediaUpload = multer
    ? multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: MAX_VIDEO_BYTES }
      })
    : null;

  app.post('/api/publishing/media/upload', checkAdmin, ensureAdminCsrf, (req, res, next) => {
    if (!mediaUpload) {
      return res.status(500).json({ success: false, error: 'Upload middleware is unavailable on this server.' });
    }
    mediaUpload.single('file')(req, res, (err) => {
      if (err) {
        return res.status(400).json({ success: false, error: err.message || 'File upload failed.' });
      }
      return next();
    });
  }, async (req, res) => {
    try {
      const file = req.file;
      if (!file) {
        return res.status(400).json({ success: false, error: 'Please select an image or video file to upload.' });
      }

      const ext = path.extname(file.originalname || '').toLowerCase();
      const mime = String(file.mimetype || '').toLowerCase();
      const isImage = ALLOWED_IMAGE_MIMES.has(mime) && ALLOWED_IMAGE_EXTS.has(ext);
      const isVideo = ALLOWED_VIDEO_MIMES.has(mime) && ALLOWED_VIDEO_EXTS.has(ext);

      if (!isImage && !isVideo) {
        return res.status(400).json({
          success: false,
          error: 'Unsupported file type. Allowed images: JPG, PNG, WebP, GIF. Allowed videos: MP4, WebM, MOV.'
        });
      }
      if (isImage && file.size > MAX_IMAGE_BYTES) {
        return res.status(413).json({ success: false, error: 'Images must be 10 MB or smaller.' });
      }
      if (isVideo && file.size > MAX_VIDEO_BYTES) {
        return res.status(413).json({ success: false, error: 'Videos must be 50 MB or smaller.' });
      }
      if (process.env.VERCEL && isVideo) {
        return res.status(413).json({
          success: false,
          code: 'USE_FIREBASE_STORAGE',
          error: 'Serverless deployments cannot persist raw video files on disk. Upload directly to Firebase Storage.'
        });
      }

      let outputBuffer = file.buffer;
      let finalExt = ext;
      let finalMime = mime;

      if (isImage && sharp && ext !== '.gif') {
        try {
          outputBuffer = await sharp(file.buffer)
            .rotate()
            .resize({ width: 1600, withoutEnlargement: true })
            .webp({ quality: 84 })
            .toBuffer();
          finalExt = '.webp';
          finalMime = 'image/webp';
        } catch (e) {
          // Keep original validated buffer if sharp cannot transcode
        }
      }

      const db = ensurePublishingCollections(readDB());
      let publicUrl = '';
      let storageProvider = 'local';

      if (process.env.VERCEL) {
        // Only images under reasonable size reach here on Vercel
        publicUrl = `data:${finalMime};base64,${outputBuffer.toString('base64')}`;
        storageProvider = 'inline';
      } else {
        fs.mkdirSync(mediaDir, { recursive: true });
        const safeName = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${finalExt}`;
        const targetPath = path.join(mediaDir, safeName);
        fs.writeFileSync(targetPath, outputBuffer);
        publicUrl = `/public/assets/media/${safeName}`;
      }

      const item = {
        id: `med_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        fileName: String(file.originalname || 'upload').replace(/[^\w.\- ]/g, '_').slice(0, 120),
        mediaType: isVideo ? 'video' : 'image',
        mimeType: finalMime,
        sizeBytes: outputBuffer.length,
        url: publicUrl,
        storageProvider,
        storagePath: storageProvider === 'local' ? publicUrl : '',
        uploadedBy: String(req.adminUser?.email || ''),
        uploadedAt: new Date().toISOString()
      };

      db.mediaLibrary.unshift(item);
      writeDB(db);
      return res.status(201).json({ success: true, media: item });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to store uploaded media.' });
    }
  });

  app.post('/api/publishing/media/register', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const body = req.body || {};
      const url = String(body.url || '').trim();
      const fileName = String(body.fileName || '').trim().slice(0, 120);
      const mediaType = body.mediaType === 'video' ? 'video' : 'image';
      const mimeType = String(body.mimeType || '').toLowerCase();
      const sizeBytes = Number(body.sizeBytes || 0);

      if (!url || !isValidMediaUrl(url)) {
        return res.status(400).json({ success: false, error: 'A valid HTTPS media URL is required.' });
      }
      if (!fileName) {
        return res.status(400).json({ success: false, error: 'File name is required.' });
      }

      const db = ensurePublishingCollections(readDB());
      const item = {
        id: `med_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        fileName: fileName.replace(/[^\w.\- ]/g, '_'),
        mediaType,
        mimeType: mimeType || (mediaType === 'video' ? 'video/mp4' : 'image/webp'),
        sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? Math.round(sizeBytes) : 0,
        url,
        storageProvider: 'firebase_storage',
        storagePath: String(body.storagePath || '').slice(0, 260),
        uploadedBy: String(req.adminUser?.email || ''),
        uploadedAt: new Date().toISOString()
      };

      db.mediaLibrary.unshift(item);
      writeDB(db);
      return res.status(201).json({ success: true, media: item });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to register uploaded media.' });
    }
  });

  app.delete('/api/publishing/media/:id', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const target = db.mediaLibrary.find(m => m.id === req.params.id);
      if (!target) {
        return res.status(404).json({ success: false, error: 'Media item not found.' });
      }
      if (target.storageProvider === 'local') {
        safeUnlinkMediaFile(target.storagePath || target.url);
      }
      db.mediaLibrary = db.mediaLibrary.filter(m => m.id !== req.params.id);
      writeDB(db);
      return res.json({ success: true, deletedStoragePath: target.storageProvider === 'firebase_storage' ? target.storagePath : '' });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to delete media item.' });
    }
  });

  // =========================================================================
  // 6. PUBLISHING HISTORY & SCHEDULED POSTS
  // =========================================================================
  app.get('/api/publishing/history', checkAdmin, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const platform = String(req.query.platform || '').trim().toLowerCase();
      const status = String(req.query.status || '').trim().toLowerCase();
      let items = [...db.publishingHistory];
      if (platform && platform !== 'all') items = items.filter(h => h.platform === platform);
      if (status && status !== 'all') items = items.filter(h => h.status === status);
      return res.json({ success: true, history: items.slice(0, 200) });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to load publishing history.' });
    }
  });

  app.post('/api/publishing/history/:id/retry', checkAdmin, ensureAdminCsrf, async (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const entry = db.publishingHistory.find(h => h.id === req.params.id);
      if (!entry) return res.status(404).json({ success: false, error: 'History record not found.' });

      if (entry.platform === 'website') {
        const post = db.blogPosts.find(p => p.id === entry.contentId);
        if (!post) return res.status(404).json({ success: false, error: 'Original blog post no longer exists.' });
        post.status = 'published';
        post.publishedAt = new Date().toISOString();
        post.updatedAt = post.publishedAt;
        const history = appendHistory(db, {
          contentId: post.id,
          contentType: 'blog',
          platform: 'website',
          title: post.title,
          status: 'published',
          externalUrl: `/blog.html?post=${encodeURIComponent(post.slug)}`
        });
        writeDB(db);
        return res.json({ success: true, post, history });
      }

      const social = db.socialPosts.find(p => p.id === entry.contentId);
      if (!social) return res.status(404).json({ success: false, error: 'Original social post no longer exists.' });

      const result = await executeOfficialSocialPublish(db, social);
      const now = new Date().toISOString();
      if (!result.ok) {
        social.status = 'failed';
        social.lastError = result.error;
        social.updatedAt = now;
        const history = appendHistory(db, {
          contentId: social.id,
          contentType: social.contentType,
          platform: social.platform,
          title: social.title || social.caption.slice(0, 70),
          status: 'failed',
          errorMessage: result.error
        });
        writeDB(db);
        return res.status(result.statusCode || 409).json({ success: false, code: result.code, error: result.error, history });
      }

      social.status = result.processing ? 'processing' : 'published';
      social.publishedAt = now;
      social.lastError = '';
      social.externalPostId = result.externalPostId || '';
      social.externalUrl = result.externalUrl || '';
      social.updatedAt = now;
      const history = appendHistory(db, {
        contentId: social.id,
        contentType: social.contentType,
        platform: social.platform,
        title: social.title || social.caption.slice(0, 70),
        status: social.status,
        externalPostId: social.externalPostId,
        externalUrl: social.externalUrl
      });
      writeDB(db);
      return res.json({ success: true, post: social, history });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Retry request failed.' });
    }
  });

  app.get('/api/publishing/scheduled', checkAdmin, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const items = [...db.scheduledPosts].sort((a, b) => new Date(a.scheduledFor || 0) - new Date(b.scheduledFor || 0));
      return res.json({ success: true, scheduled: items });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to load scheduled posts.' });
    }
  });

  app.delete('/api/publishing/scheduled/:id', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const item = db.scheduledPosts.find(s => s.id === req.params.id);
      if (!item) return res.status(404).json({ success: false, error: 'Schedule entry not found.' });

      db.scheduledPosts = db.scheduledPosts.filter(s => s.id !== req.params.id);
      if (item.platform === 'website') {
        const bp = db.blogPosts.find(p => p.id === item.contentId);
        if (bp && bp.status === 'scheduled') {
          bp.status = 'draft';
          bp.scheduledFor = null;
          bp.updatedAt = new Date().toISOString();
        }
      } else {
        const sp = db.socialPosts.find(p => p.id === item.contentId);
        if (sp && sp.status === 'scheduled') {
          sp.status = 'draft';
          sp.scheduledFor = null;
          sp.updatedAt = new Date().toISOString();
        }
      }
      writeDB(db);
      return res.json({ success: true });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to cancel scheduled post.' });
    }
  });

  // =========================================================================
  // 7. OFFICIAL OAUTH 2.0 CONNECTIONS (YouTube, Facebook, TikTok)
  // =========================================================================
  app.get('/api/publishing/connections', checkAdmin, (req, res) => {
    try {
      const db = ensurePublishingCollections(readDB());
      const appUrlConfigured = Boolean(getAppBaseUrl());
      const connections = ALLOWED_PLATFORMS.map(p => getPublicConnectionSummary(db, p));
      return res.json({ success: true, appUrlConfigured, connections });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to read platform connection statuses.' });
    }
  });

  app.get('/api/publishing/oauth/:platform/url', checkAdmin, (req, res) => {
    const platform = String(req.params.platform || '').toLowerCase();
    const cfg = getPlatformConfig(platform);
    if (!cfg) {
      return res.status(400).json({ success: false, error: 'Unsupported OAuth platform.' });
    }
    if (!cfg.configured) {
      return res.status(400).json({
        success: false,
        code: 'NOT_CONFIGURED',
        error: `${cfg.displayName} OAuth is not configured on the server. Set ${cfg.requiredEnvVars.join(', ')} first.`,
        requiredEnvVars: cfg.requiredEnvVars
      });
    }

    pruneOAuthStates();
    const state = crypto.randomBytes(24).toString('hex');
    const nonce = crypto.randomBytes(24).toString('hex');
    const nonceHash = crypto.createHash('sha256').update(nonce, 'utf8').digest();

    globalThis.__publishingOAuthStates.set(state, {
      platform,
      nonceHash,
      adminEmail: String(req.adminUser?.email || ''),
      expiresAt: Date.now() + OAUTH_STATE_TTL_MS
    });

    const isSecure = isHttpsReq(req);
    const cookieOpts = {
      httpOnly: true,
      sameSite: isSecure ? 'none' : 'lax',
      secure: isSecure,
      maxAge: OAUTH_STATE_TTL_MS,
      path: `/api/publishing/oauth/${platform}/callback`
    };
    res.cookie(`pub_oauth_nonce_${platform}`, nonce, cookieOpts);

    let authUrl = '';
    if (platform === 'youtube') {
      const qs = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        response_type: 'code',
        scope: cfg.scopes.join(' '),
        access_type: 'offline',
        prompt: 'consent',
        state
      });
      authUrl = `${cfg.authUrl}?${qs.toString()}`;
    } else if (platform === 'facebook') {
      const qs = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        response_type: 'code',
        scope: cfg.scopes.join(','),
        state
      });
      authUrl = `${cfg.authUrl}?${qs.toString()}`;
    } else if (platform === 'tiktok') {
      const qs = new URLSearchParams({
        client_key: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        response_type: 'code',
        scope: cfg.scopes.join(','),
        state
      });
      authUrl = `${cfg.authUrl}?${qs.toString()}`;
    }

    return res.json({ success: true, url: authUrl });
  });

  async function handleOAuthCallback(req, res) {
    const platform = String(req.params.platform || '').toLowerCase();
    const cfg = getPlatformConfig(platform);
    const targetOrigin = getTargetOrigin(getAppBaseUrl());
    const cookieName = `pub_oauth_nonce_${platform}`;
    const isSecure = isHttpsReq(req);

    res.clearCookie(cookieName, {
      httpOnly: true,
      sameSite: isSecure ? 'none' : 'lax',
      secure: isSecure,
      path: `/api/publishing/oauth/${platform}/callback`
    });

    const fail = (statusCode, errorMsg) => {
      return res.status(statusCode).type('html').send(renderOAuthPopupHtml({
        type: 'OAUTH_AUTH_ERROR',
        platform,
        error: errorMsg
      }, targetOrigin));
    };

    if (!cfg || !cfg.configured) {
      return fail(400, 'OAuth platform is not configured on the server.');
    }

    const state = String(req.query.state || '');
    const code = String(req.query.code || '');
    const providerError = String(req.query.error_description || req.query.error || '');
    if (providerError) {
      return fail(400, `Authorization denied: ${providerError}`);
    }
    if (!state || !code) {
      return fail(400, 'Missing authorization code or state parameter.');
    }

    const stateRec = globalThis.__publishingOAuthStates.get(state);
    globalThis.__publishingOAuthStates.delete(state);
    if (!stateRec || stateRec.platform !== platform || stateRec.expiresAt <= Date.now()) {
      return fail(400, 'OAuth state is invalid or expired. Please try connecting again.');
    }

    const nonceCookie = String((req.cookies && req.cookies[cookieName]) || '');
    if (!nonceCookie) {
      return fail(400, 'Browser security cookie missing. Ensure third-party cookies are enabled and try again.');
    }
    const providedHash = crypto.createHash('sha256').update(nonceCookie, 'utf8').digest();
    if (providedHash.length !== stateRec.nonceHash.length || !crypto.timingSafeEqual(providedHash, stateRec.nonceHash)) {
      return fail(400, 'OAuth browser verification failed.');
    }

    try {
      let tokenJson = {};
      if (platform === 'youtube') {
        const body = new URLSearchParams({
          code,
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: cfg.redirectUri,
          grant_type: 'authorization_code'
        });
        const tRes = await fetch(cfg.tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString()
        });
        tokenJson = await tRes.json().catch(() => ({}));
        if (!tRes.ok || !tokenJson.access_token) {
          return fail(400, tokenJson.error_description || tokenJson.error || 'Failed to exchange YouTube OAuth token.');
        }
      } else if (platform === 'facebook') {
        const qs = new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: cfg.redirectUri,
          code
        });
        const tRes = await fetch(`${cfg.tokenUrl}?${qs.toString()}`);
        tokenJson = await tRes.json().catch(() => ({}));
        if (!tRes.ok || !tokenJson.access_token) {
          return fail(400, tokenJson.error?.message || 'Failed to exchange Facebook OAuth token.');
        }
      } else if (platform === 'tiktok') {
        const body = new URLSearchParams({
          client_key: cfg.clientId,
          client_secret: cfg.clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: cfg.redirectUri
        });
        const tRes = await fetch(cfg.tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString()
        });
        tokenJson = await tRes.json().catch(() => ({}));
        if (!tRes.ok || !tokenJson.access_token) {
          return fail(400, tokenJson.error_description || tokenJson.message || 'Failed to exchange TikTok OAuth token.');
        }
      }

      // Fetch real profile metadata (best effort)
      let accountName = cfg.displayName;
      let accountId = '';
      let pageId = cfg.pageId || '';
      let pageAccessToken = '';

      if (platform === 'youtube') {
        try {
          const chRes = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
            headers: { Authorization: `Bearer ${tokenJson.access_token}` }
          });
          const chJson = await chRes.json().catch(() => ({}));
          const first = Array.isArray(chJson.items) && chJson.items[0];
          if (first) {
            accountId = String(first.id || '');
            accountName = String(first.snippet?.title || 'YouTube Channel');
          }
        } catch (e) {}
      } else if (platform === 'facebook') {
        try {
          const pagesRes = await fetch(`https://graph.facebook.com/v20.0/me/accounts?access_token=${encodeURIComponent(tokenJson.access_token)}`);
          const pagesJson = await pagesRes.json().catch(() => ({}));
          const pages = Array.isArray(pagesJson.data) ? pagesJson.data : [];
          const selected = pages.find(p => String(p.id) === String(pageId)) || pages[0];
          if (selected) {
            pageId = String(selected.id || '');
            accountId = pageId;
            accountName = String(selected.name || 'Facebook Page');
            pageAccessToken = String(selected.access_token || '');
          }
        } catch (e) {}
      } else if (platform === 'tiktok') {
        try {
          const uRes = await fetch('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name', {
            headers: { Authorization: `Bearer ${tokenJson.access_token}` }
          });
          const uJson = await uRes.json().catch(() => ({}));
          if (uJson.data?.user) {
            accountId = String(uJson.data.user.open_id || tokenJson.open_id || '');
            accountName = String(uJson.data.user.display_name || 'TikTok Account');
          }
        } catch (e) {}
      }

      const now = new Date().toISOString();
      const expiresInSec = Number(tokenJson.expires_in || 3600);
      const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();

      const db = ensurePublishingCollections(readDB());
      db.publishingOAuthTokens = db.publishingOAuthTokens.filter(t => t.platform !== platform);
      db.publishingOAuthTokens.push({
        platform,
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token || '',
        pageId,
        pageAccessToken,
        expiresAt,
        updatedAt: now
      });

      db.socialConnections = db.socialConnections.filter(c => c.platform !== platform);
      db.socialConnections.push({
        platform,
        displayName: cfg.displayName,
        connected: true,
        status: 'connected',
        accountName,
        accountId,
        pageId,
        connectedAt: now,
        expiresAt,
        lastError: '',
        updatedAt: now
      });
      writeDB(db);

      return res.status(200).type('html').send(renderOAuthPopupHtml({
        type: 'OAUTH_AUTH_SUCCESS',
        platform,
        accountName
      }, targetOrigin));
    } catch (err) {
      return fail(500, 'Unexpected error completing OAuth token exchange.');
    }
  }

  app.get([
    '/api/publishing/oauth/:platform/callback',
    '/api/publishing/oauth/:platform/callback/'
  ], handleOAuthCallback);

  app.post('/api/publishing/connections/:platform/disconnect', checkAdmin, ensureAdminCsrf, (req, res) => {
    try {
      const platform = String(req.params.platform || '').toLowerCase();
      if (!ALLOWED_PLATFORMS.includes(platform)) {
        return res.status(400).json({ success: false, error: 'Unsupported platform.' });
      }
      const db = ensurePublishingCollections(readDB());
      db.publishingOAuthTokens = db.publishingOAuthTokens.filter(t => t.platform !== platform);
      db.socialConnections = db.socialConnections.filter(c => c.platform !== platform);
      db.socialConnections.push({
        platform,
        displayName: getPlatformConfig(platform).displayName,
        connected: false,
        status: 'disconnected',
        accountName: '',
        accountId: '',
        pageId: '',
        connectedAt: null,
        expiresAt: null,
        lastError: '',
        updatedAt: new Date().toISOString()
      });
      writeDB(db);
      return res.json({ success: true, connection: getPublicConnectionSummary(db, platform) });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to disconnect account.' });
    }
  });

  // =========================================================================
  // 8. SOCIAL VIDEO LINK RESOLVER (for clean social feed on blog.html)
  // =========================================================================
  const SOCIAL_ALLOWED_HOSTS = new Set([
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtu.be',
    'tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vt.tiktok.com', 'vm.tiktok.com',
    'facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'fb.watch',
    'instagram.com', 'www.instagram.com',
    'vimeo.com', 'www.vimeo.com', 'player.vimeo.com'
  ]);

  function isAllowlistedSocialUrl(raw) {
    try {
      const u = new URL(String(raw || '').trim());
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
      const host = u.hostname.toLowerCase();
      return SOCIAL_ALLOWED_HOSTS.has(host);
    } catch (e) {
      return false;
    }
  }

  function parseSocialVideoUrl(rawUrl) {
    let parsed;
    try {
      parsed = new URL(String(rawUrl || '').trim());
    } catch (e) {
      return null;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathStr = parsed.pathname || '';

    // 1. YouTube & Shorts & Live
    if (host === 'youtu.be') {
      const id = pathStr.replace(/^\/+/, '').split('/')[0];
      if (/^[a-zA-Z0-9_-]{11}$/.test(id)) {
        return {
          url: parsed.href,
          platform: 'youtube',
          videoId: id,
          aspect: 'landscape',
          embedUrl: `https://www.youtube-nocookie.com/embed/${id}?rel=0&modestbranding=1`,
          thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
        };
      }
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const watchId = parsed.searchParams.get('v');
      if (watchId && /^[a-zA-Z0-9_-]{11}$/.test(watchId)) {
        return {
          url: parsed.href,
          platform: 'youtube',
          videoId: watchId,
          aspect: 'landscape',
          embedUrl: `https://www.youtube-nocookie.com/embed/${watchId}?rel=0&modestbranding=1`,
          thumbnailUrl: `https://i.ytimg.com/vi/${watchId}/hqdefault.jpg`
        };
      }
      const shortMatch = pathStr.match(/^\/(shorts|embed|live)\/([a-zA-Z0-9_-]{11})/);
      if (shortMatch) {
        const isShort = shortMatch[1] === 'shorts';
        const id = shortMatch[2];
        return {
          url: parsed.href,
          platform: 'youtube',
          videoId: id,
          aspect: isShort ? 'vertical' : 'landscape',
          embedUrl: `https://www.youtube-nocookie.com/embed/${id}?rel=0&modestbranding=1`,
          thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
        };
      }
    }

    // 2. TikTok
    if (host === 'tiktok.com' || host === 'm.tiktok.com') {
      const vidMatch = pathStr.match(/\/video\/(\d{8,25})/);
      if (vidMatch) {
        const id = vidMatch[1];
        return {
          url: parsed.href,
          platform: 'tiktok',
          videoId: id,
          aspect: 'vertical',
          embedUrl: `https://www.tiktok.com/embed/v2/${id}`,
          thumbnailUrl: ''
        };
      }
    }

    // 3. Facebook Videos & Reels
    if (host === 'facebook.com' || host === 'm.facebook.com' || host === 'web.facebook.com') {
      const isReel = /\/reel\//i.test(pathStr) || /\/share\/r\//i.test(pathStr);
      const reelMatch = pathStr.match(/\/reel\/(\d+)/i);
      const vidParam = parsed.searchParams.get('v');
      const videosMatch = pathStr.match(/\/videos\/(?:[^/]+\/)?(\d+)/i);
      const videoId = (reelMatch && reelMatch[1]) || (vidParam && /^\d+$/.test(vidParam) ? vidParam : '') || (videosMatch && videosMatch[1]) || '';
      const canonical = parsed.href;
      return {
        url: canonical,
        platform: 'facebook',
        videoId,
        aspect: isReel ? 'vertical' : 'landscape',
        embedUrl: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(canonical)}&show_text=false&width=560`,
        thumbnailUrl: ''
      };
    }

    // 4. Instagram Reels & Posts
    if (host === 'instagram.com') {
      const igMatch = pathStr.match(/^\/(reel|reels|p|tv)\/([a-zA-Z0-9_-]+)/i);
      if (igMatch) {
        const kind = igMatch[1].toLowerCase() === 'p' ? 'p' : 'reel';
        const code = igMatch[2];
        return {
          url: parsed.href,
          platform: 'instagram',
          videoId: code,
          aspect: kind === 'reel' ? 'vertical' : 'square',
          embedUrl: `https://www.instagram.com/${kind}/${code}/embed`,
          thumbnailUrl: ''
        };
      }
    }

    // 5. Vimeo
    if (host === 'vimeo.com' || host === 'player.vimeo.com') {
      const vmMatch = pathStr.match(/\/(?:video\/)?(\d{5,15})/);
      if (vmMatch) {
        const id = vmMatch[1];
        return {
          url: parsed.href,
          platform: 'vimeo',
          videoId: id,
          aspect: 'landscape',
          embedUrl: `https://player.vimeo.com/video/${id}`,
          thumbnailUrl: ''
        };
      }
    }

    // 6. Direct MP4 / WebM / MOV Video URL
    if (/\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(pathStr)) {
      return {
        url: parsed.href,
        platform: 'direct',
        videoId: '',
        aspect: 'landscape',
        embedUrl: parsed.href,
        thumbnailUrl: ''
      };
    }

    return null;
  }

  app.post('/api/blog-videos/resolve', checkAdmin, ensureAdminCsrf, async (req, res) => {
    try {
      const rawUrl = String((req.body && req.body.url) || '').trim();
      if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
        return res.status(400).json({ success: false, error: 'Please enter a valid video link starting with https://' });
      }

      // If direct video link, return immediately without outbound fetch
      const directCheck = parseSocialVideoUrl(rawUrl);
      if (directCheck && directCheck.platform === 'direct') {
        return res.json({ success: true, video: directCheck, suggestedCaption: '' });
      }

      let resolvedUrl = rawUrl;
      const needsRedirectFollow = /^https?:\/\/(vt\.tiktok\.com|vm\.tiktok\.com|fb\.watch|m\.facebook\.com|(?:www\.)?facebook\.com\/share\/)/i.test(rawUrl);

      if (needsRedirectFollow && isAllowlistedSocialUrl(rawUrl)) {
        let current = rawUrl;
        for (let hop = 0; hop < 4; hop++) {
          if (!isAllowlistedSocialUrl(current)) break;
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 5000);
            const r = await fetch(current, {
              method: 'GET',
              redirect: 'manual',
              signal: ctrl.signal,
              headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HabibiFixEmbedResolver/1.0)' }
            });
            clearTimeout(timer);
            const loc = r.headers.get('location');
            if (!loc) break;
            const nextUrl = new URL(loc, current).href;
            if (!isAllowlistedSocialUrl(nextUrl)) break;
            current = nextUrl;
            resolvedUrl = nextUrl;
            if (r.status < 300 || r.status >= 400) break;
          } catch (e) {
            break;
          }
        }
      }

      const parsed = parseSocialVideoUrl(resolvedUrl) || directCheck;
      if (!parsed) {
        return res.status(400).json({
          success: false,
          error: 'Could not detect a playable video from that link. Supported: YouTube, TikTok, Facebook, Instagram, Vimeo, or direct MP4/WebM.'
        });
      }

      // Best-effort public oEmbed title & thumbnail enrichment
      let suggestedCaption = '';
      if (parsed.platform === 'youtube') {
        try {
          const oe = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.url)}&format=json`);
          if (oe.ok) {
            const d = await oe.json();
            if (d.title) suggestedCaption = String(d.title).slice(0, 300);
            if (d.thumbnail_url) parsed.thumbnailUrl = String(d.thumbnail_url);
          }
        } catch (e) {}
      } else if (parsed.platform === 'tiktok') {
        try {
          const oe = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(parsed.url)}`);
          if (oe.ok) {
            const d = await oe.json();
            if (d.title) suggestedCaption = String(d.title).slice(0, 300);
            if (d.thumbnail_url) parsed.thumbnailUrl = String(d.thumbnail_url);
          }
        } catch (e) {}
      } else if (parsed.platform === 'vimeo') {
        try {
          const oe = await fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(parsed.url)}`);
          if (oe.ok) {
            const d = await oe.json();
            if (d.title) suggestedCaption = String(d.title).slice(0, 300);
            if (d.thumbnail_url) parsed.thumbnailUrl = String(d.thumbnail_url);
          }
        } catch (e) {}
      }

      return res.json({ success: true, video: parsed, suggestedCaption });
    } catch (err) {
      return res.status(500).json({ success: false, error: 'Failed to resolve video link.' });
    }
  });
}

module.exports = { registerPublishingRoutes };
