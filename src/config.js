require('dotenv').config({ quiet: true });

const isProd = process.env.NODE_ENV === 'production';

const config = {
  isProd,
  port: Number(process.env.PORT) || 3000,
  databaseUrl: process.env.DATABASE_URL || 'postgres://localhost:5432/xcution',
  sessionSecret: process.env.SESSION_SECRET || '',
  // One-time code that turns the very first signup into an admin.
  // Ignored as soon as any account exists.
  adminSetupCode: (process.env.ADMIN_SETUP_CODE || '').trim(),
  cloudinaryEnabled: Boolean(process.env.CLOUDINARY_URL),
  siteName: process.env.SITE_NAME || 'Xcution',
  discordUrl: process.env.DISCORD_URL || '',
  maxImageBytes: 10 * 1024 * 1024, // Cloudinary free plan limit for images
  maxVideoBytes: 100 * 1024 * 1024, // Cloudinary free plan limit for videos
  maxFilesPerPost: 8,
  maxAvatarBytes: 5 * 1024 * 1024,
};

if (isProd && config.sessionSecret.length < 32) {
  console.error('SESSION_SECRET must be set to a long random value (32+ characters) in production.');
  process.exit(1);
}
if (!config.sessionSecret) {
  config.sessionSecret = 'dev-only-secret-change-me-dev-only-secret';
}

module.exports = config;
