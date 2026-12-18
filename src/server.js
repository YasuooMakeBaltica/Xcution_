const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const config = require('./config');
const { pool, migrate } = require('./db');
const storage = require('./storage');
const helpers = require('./helpers');
const { loadUser, csrfProtect } = require('./middleware');
const authRoutes = require('./routes/auth');
const { router: postRoutes } = require('./routes/posts');
const adminRoutes = require('./routes/admin');
const accountRoutes = require('./routes/account');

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

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https://res.cloudinary.com'],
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
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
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
app.use(postRoutes);

app.use((req, res) => {
  res.status(404).render('error', { title: 'Not found', message: "That page doesn't exist." });
});

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  if (res.headersSent) return;
  res.status(500).render('error', { title: 'Error', message: 'Something went wrong. Try again in a moment.' });
});

migrate()
  .then(() => {
    app.listen(config.port, () => {
      console.log(`${config.siteName} running on port ${config.port}`);
      console.log(`Media storage: ${config.cloudinaryEnabled ? 'Cloudinary' : 'local ./uploads (dev only)'}`);
    });
  })
  .catch((err) => {
    console.error('Could not set up the database:', err.message);
    process.exit(1);
  });
