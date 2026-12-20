const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const config = require('./config');
const { pool, query, migrate } = require('./db');
const storage = require('./storage');
const helpers = require('./helpers');
const { loadUser, csrfProtect } = require('./middleware');
const authRoutes = require('./routes/auth');
const { router: postRoutes } = require('./routes/posts');
const adminRoutes = require('./routes/admin');
const accountRoutes = require('./routes/account');
const chatRoutes = require('./routes/chats');
const { trustProxy } = require('./client-ip');

const app = express();
app.set('trust proxy', trustProxy); // Render sits behind its own proxy and Cloudflare (see client-ip.js)
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.disable('x-powered-by');

app.locals.siteName = config.siteName;
app.locals.discordUrl = config.discordUrl;
app.locals.formatText = helpers.formatText;
app.locals.highlight = helpers.highlight;
app.locals.timeAgo = helpers.timeAgo;
app.locals.mediaUrl = helpers.mediaUrl;
app.locals.REACTIONS = helpers.REACTIONS;
app.locals.rankClass = helpers.rankClass;

// Script and style links carry a fingerprint of the file (/app.js?v=1a2b3c),
// so after every update browsers fetch the new file instead of a cached old one.
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const fingerprints = {};
app.locals.asset = (file) => {
  if (!(file in fingerprints)) {
    try {
      fingerprints[file] = crypto.createHash('sha256').update(fs.readFileSync(path.join(PUBLIC_DIR, file))).digest('hex').slice(0, 10);
    } catch {
      fingerprints[file] = '';
    }
  }
  return `/${file}${fingerprints[file] ? `?v=${fingerprints[file]}` : ''}`;
};

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https://res.cloudinary.com'],
      connectSrc: ["'self'", 'https://res.cloudinary.com'],
      mediaSrc: ["'self'", 'blob:', 'https://res.cloudinary.com'],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: config.isProd ? [] : null,
    },
  },
}));

// Health check; also shows which version is running (Render sets RENDER_GIT_COMMIT).
app.get('/healthz', (req, res) => res.type('text').send(`ok ${(process.env.RENDER_GIT_COMMIT || 'dev').slice(0, 7)}`));

// Installable app: the service worker (see service-worker.js) and the page it
// shows when the phone is offline. The worker's file list uses the current
// fingerprints, so each update ships a new worker that replaces the old files.
const OFFLINE_VIEW = path.join(__dirname, '..', 'views', 'offline.ejs');
let serviceWorker = null;
function buildServiceWorker() {
  const asset = app.locals.asset;
  const files = [asset('style.css'), asset('app.js'), asset('lock.js'), asset('call.js'), asset('favicon.svg'),
    '/fonts/stencil-900.woff2', '/fonts/display-800.woff2', '/icons/icon-192.png'];
  const version = crypto.createHash('sha256')
    .update(files.join('|')).update(fs.readFileSync(OFFLINE_VIEW))
    .digest('hex').slice(0, 10);
  return fs.readFileSync(path.join(__dirname, 'service-worker.js'), 'utf8')
    .replace("'__VERSION__'", JSON.stringify(version))
    .replace('__FILES__', JSON.stringify(files));
}
app.get('/sw.js', (req, res) => {
  if (!serviceWorker) serviceWorker = buildServiceWorker();
  res.set({ 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.send(serviceWorker);
});
app.get('/offline', (req, res) => res.render('offline'));

// Proves the Android app belongs to this site, so it opens without an address bar.
app.get('/.well-known/assetlinks.json', (req, res) => {
  res.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: config.androidApp.packageName,
      sha256_cert_fingerprints: [config.androidApp.certFingerprint],
    },
  }]);
});

app.use(express.static(PUBLIC_DIR, {
  maxAge: '1h',
  setHeaders(res, file) {
    if (file.endsWith('.webmanifest')) res.set('Cache-Control', 'no-cache');
    if (file.endsWith('.apk')) res.set({ 'Cache-Control': 'no-cache', 'Content-Disposition': 'attachment; filename="XCUTION.apk"' });
  },
}));
if (!config.cloudinaryEnabled) app.use('/uploads', express.static(storage.UPLOAD_DIR, { maxAge: '7d' }));

app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(session({
  name: 'xc.sid',
  store: new PgSession({ pool, createTableIfMissing: true }),
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
  },
}));
// Save the login before redirecting. Otherwise the browser can load the next
// page before a message like "Member banned." is stored, and it never shows.
app.use((req, res, next) => {
  const redirect = res.redirect.bind(res);
  res.redirect = (...args) => {
    if (!req.session) return redirect(...args); // logged out just now
    req.session.save((err) => (err ? next(err) : redirect(...args)));
  };
  next();
});
app.use(loadUser);
app.use(csrfProtect);

app.use(authRoutes);
app.use(accountRoutes);
app.use('/admin', adminRoutes);
app.use(chatRoutes);
app.use(postRoutes);

app.use((req, res) => {
  res.status(404).render('error', { title: 'Not found', message: "That page doesn't exist." });
});

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  if (res.headersSent) return;
  res.status(500).render('error', { title: 'Error', message: 'Something went wrong. Try again in a moment.' });
});

// Pictures saved on Render's disk before Cloudinary was set up are wiped on
// every restart, so forget them and show the member's letter instead.
async function dropLostLocalAvatars() {
  if (!config.cloudinaryEnabled) return;
  const { rowCount } = await query(`UPDATE users SET avatar_url = NULL, avatar_storage_id = NULL
    WHERE avatar_storage_id LIKE 'local:%'`);
  if (rowCount) console.log(`Cleared ${rowCount} profile picture(s) saved before Cloudinary was set up. Those members can upload them again.`);
}

// Render's free plan puts the site to sleep after 15 minutes without visitors,
// and waking it up takes up to a minute. Visiting ourselves every 10 minutes
// keeps it awake. Render sets RENDER_EXTERNAL_URL; set KEEP_AWAKE=off to stop it.
function keepAwake() {
  if (!config.keepAwakeUrl) return;
  const url = new URL('/healthz', config.keepAwakeUrl);
  setInterval(() => {
    fetch(url, { signal: AbortSignal.timeout(30000) }).catch(() => {});
  }, 10 * 60 * 1000).unref();
  console.log(`Keeping the site awake: visiting ${url.origin} every 10 minutes.`);
}

migrate()
  .then(dropLostLocalAvatars)
  .then(() => {
    app.listen(config.port, () => {
      console.log(`${config.siteName} running on port ${config.port}`);
      console.log(`Media storage: ${config.cloudinaryEnabled ? 'Cloudinary' : 'local ./uploads (dev only)'}`);
      keepAwake();
    });
  })
  .catch((err) => {
    console.error(`Could not set up the database${dbLocation()}: ${describeDbError(err)}`);
    process.exit(1);
  });

// Where we tried to connect, without the password.
function dbLocation() {
  try {
    const url = new URL(config.databaseUrl);
    return ` at ${url.hostname}${url.port ? `:${url.port}` : ''}${url.pathname}`;
  } catch {
    return '';
  }
}

// Some connection errors (e.g. several addresses all refusing) have an empty
// message, so include codes, the errors inside them, and a hint for common causes.
function describeDbError(err) {
  const inner = Array.isArray(err.errors) ? err.errors : [];
  const codes = [err.code, ...inner.map((e) => e.code)].filter(Boolean);
  const text = [err.message, ...inner.map((e) => e.message)].filter(Boolean).join('; ') || String(err);
  const hints = {
    ECONNREFUSED: 'Nothing is accepting connections at that address. Check DATABASE_URL is your Neon connection string.',
    ENOTFOUND: 'That database address does not exist. Copy the connection string from Neon again.',
    ETIMEDOUT: 'The database did not answer in time. Check the address in DATABASE_URL.',
    '28P01': 'Wrong database username or password. Copy the connection string from Neon again.',
    '3D000': 'That database name does not exist. Copy the connection string from Neon again.',
  };
  const hint = codes.map((code) => hints[code]).find(Boolean);
  return hint ? `${text}\n${hint}` : text;
}
