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

const app = express();
app.set('trust proxy', 1); // Render sits behind a proxy
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.disable('x-powered-by');

app.locals.siteName = config.siteName;
app.locals.discordUrl = config.discordUrl;
app.locals.formatText = helpers.formatText;
app.locals.timeAgo = helpers.timeAgo;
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

app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(PUBLIC_DIR, { maxAge: '1h' }));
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

migrate()
  .then(dropLostLocalAvatars)
  .then(() => {
    app.listen(config.port, () => {
      console.log(`${config.siteName} running on port ${config.port}`);
      console.log(`Media storage: ${config.cloudinaryEnabled ? 'Cloudinary' : 'local ./uploads (dev only)'}`);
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
