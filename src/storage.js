// File storage for post media.
// - Production (CLOUDINARY_URL set): files go to Cloudinary, so they survive
//   Render free-plan restarts.
// - Local dev (no CLOUDINARY_URL): files are copied into ./uploads.
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

// UPLOAD_DIR is only set by the automated tests, to keep their files out of the way.
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');

const EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'application/octet-stream': '.bin', // scrambled chat files
};

function kindOf(mimetype) {
  if (!EXTENSIONS[mimetype]) return null;
  if (mimetype === 'application/octet-stream') return 'enc';
  return mimetype.startsWith('image/') ? 'image' : 'video';
}

let cloudinary = null;
if (config.cloudinaryEnabled) {
  cloudinary = require('cloudinary').v2; // reads CLOUDINARY_URL from the environment
  cloudinary.config({ secure: true });
}

async function save(file, { avatar = false, chat = false } = {}) {
  const kind = kindOf(file.mimetype);
  if (cloudinary) {
    const folder = avatar ? 'xcution/avatars' : chat ? 'xcution/chats' : 'xcution';
    const options = { resource_type: kind === 'enc' ? 'raw' : kind, folder };
    // Profile pictures are cropped to a square around the face when uploaded.
    if (avatar) options.transformation = [{ width: 256, height: 256, crop: 'fill', gravity: 'face' }];
    const result = kind === 'video'
      ? await new Promise((resolve, reject) => {
          cloudinary.uploader.upload_large(file.path, { ...options, chunk_size: 6 * 1024 * 1024 },
            (err, res) => (err ? reject(err) : resolve(res)));
        })
      : await cloudinary.uploader.upload(file.path, options);
    return { kind, url: result.secure_url, storageId: `${options.resource_type}:${result.public_id}` };
  }

  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const name = crypto.randomBytes(16).toString('hex') + EXTENSIONS[file.mimetype];
  await fs.copyFile(file.path, path.join(UPLOAD_DIR, name));
  return { kind, url: `/uploads/${name}`, storageId: `local:${name}` };
}

async function remove(storageId) {
  try {
    const [type, id] = [storageId.slice(0, storageId.indexOf(':')), storageId.slice(storageId.indexOf(':') + 1)];
    if (type === 'local') {
      await fs.unlink(path.join(UPLOAD_DIR, path.basename(id)));
    } else if (cloudinary) {
      await cloudinary.uploader.destroy(id, { resource_type: type });
    }
  } catch (err) {
    console.warn('Could not delete stored file', storageId, err.message);
  }
}

module.exports = { save, remove, kindOf, UPLOAD_DIR };
