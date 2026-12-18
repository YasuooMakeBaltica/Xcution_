require('dotenv').config({ quiet: true });

const isProd = process.env.NODE_ENV === 'production';

// Values pasted into a hosting dashboard often pick up extra bits: spaces,
// quotes, a "KEY=" prefix, or the "psql" command Neon shows in front of the
// connection string. Strip those, and write the cleaned value back so
// libraries that read the environment themselves (Cloudinary) see it too.
function clean(name) {
  let value = (process.env[name] || '').trim();
  if (value.toUpperCase().startsWith(`${name}=`)) value = value.slice(name.length + 1).trim();
  value = value.replace(/^psql\s+/i, '').trim();
  value = value.replace(/^(['"])(.*)\1$/, '$2').trim();
  if (value) process.env[name] = value;
  else delete process.env[name];
  return value;
}

function fail(message) {
  console.error(`Setup problem: ${message}`);
  process.exit(1);
}

const databaseUrl = clean('DATABASE_URL');
const cloudinaryUrl = clean('CLOUDINARY_URL');
const sessionSecret = clean('SESSION_SECRET');

if (isProd && sessionSecret.length < 32) {
  fail('SESSION_SECRET must be set to a long random value (32+ characters) in production.');
}
if (isProd && !databaseUrl) {
  fail('DATABASE_URL is not set. Add your Neon connection string (it starts with postgresql://) to the environment settings.');
}
if (databaseUrl && !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
  fail('DATABASE_URL should start with postgresql:// - copy the whole connection string from Neon again.');
}
if (databaseUrl && /\*{3,}/.test(databaseUrl)) {
  fail('DATABASE_URL has a hidden password (****) in it. In Neon, turn on "Show password" before copying.');
}
if (cloudinaryUrl && !/^cloudinary:\/\//i.test(cloudinaryUrl)) {
  fail('CLOUDINARY_URL should start with cloudinary:// - copy the "API environment variable" from the Cloudinary dashboard.');
}
if (cloudinaryUrl && /[<>]|\*{3,}/.test(cloudinaryUrl)) {
  fail('CLOUDINARY_URL still has a placeholder or hidden secret in it. Put your real API Secret in (Cloudinary: Settings > API Keys).');
}

const config = {
  isProd,
  port: Number(process.env.PORT) || 3000,
  databaseUrl: databaseUrl || 'postgres://localhost:5432/xcution',
  sessionSecret: sessionSecret || 'dev-only-secret-change-me-dev-only-secret',
  // One-time code that turns the very first signup into an admin.
  // Ignored as soon as any account exists.
  adminSetupCode: (process.env.ADMIN_SETUP_CODE || '').trim(),
  cloudinaryEnabled: Boolean(cloudinaryUrl),
  siteName: process.env.SITE_NAME || 'Xcution',
  // The Android app (android/ folder): its id and the fingerprint of the key it's
  // signed with. The site publishes these so links to the site open in the app.
  androidApp: {
    packageName: 'com.xcution.app',
    certFingerprint: '6A:44:FD:52:CA:57:A7:93:A7:6A:C3:64:AE:00:FC:F0:2E:8E:C8:B2:E2:35:2C:4A:B7:29:69:F8:50:E8:86:62',
  },
  discordUrl: (process.env.DISCORD_URL || '').trim(),
  keepAwakeUrl: process.env.KEEP_AWAKE === 'off' ? '' : (process.env.RENDER_EXTERNAL_URL || '').trim(),
  maxImageBytes: 10 * 1024 * 1024, // Cloudinary free plan limit for images
  maxVideoBytes: 100 * 1024 * 1024, // Cloudinary free plan limit for videos
  maxFilesPerPost: 8,
  maxFilesPerMessage: 4,
  maxEncryptedBytes: 10 * 1024 * 1024, // Cloudinary free plan limit for raw files
  maxAvatarBytes: 5 * 1024 * 1024,
};

module.exports = config;
