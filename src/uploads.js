// Shared file-upload handling for post media and profile pictures.
const os = require('os');
const fs = require('fs/promises');
const multer = require('multer');
const config = require('./config');
const storage = require('./storage');

const MB = 1024 * 1024;

// Returns middleware that parses a multipart form. Problems are put on
// req.uploadError (instead of throwing) so the route can show a friendly message.
function uploader({ field, maxFiles, imagesOnly, encrypted }) {
  const upload = multer({
    dest: os.tmpdir(),
    limits: { fileSize: imagesOnly ? config.maxAvatarBytes : config.maxVideoBytes, files: maxFiles, fields: 10 },
    fileFilter: (req, file, cb) => {
      const kind = storage.kindOf(file.mimetype);
      if (kind === 'enc' ? encrypted : kind && (!imagesOnly || kind === 'image')) return cb(null, true);
      cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
    },
  });
  const parse = maxFiles === 1 ? upload.single(field) : upload.array(field, maxFiles);
  return (req, res, next) => {
    parse(req, res, (err) => {
      if (err) {
        const messages = {
          LIMIT_FILE_SIZE: imagesOnly
            ? `That picture is too big (max ${config.maxAvatarBytes / MB} MB).`
            : 'A file is too big. Images can be up to 10 MB and videos up to 100 MB.',
          LIMIT_FILE_COUNT: `You can attach up to ${maxFiles} files.`,
          LIMIT_UNEXPECTED_FILE: imagesOnly
            ? 'Only JPG, PNG, GIF or WEBP pictures are allowed.'
            : 'Only JPG, PNG, GIF, WEBP images and MP4, WEBM, MOV videos are allowed.',
        };
        req.uploadError = messages[err.code] || 'Upload failed.';
      }
      // Normalise to an array so routes can treat both cases the same way.
      req.uploadedFiles = req.files || (req.file ? [req.file] : []);
      next();
    });
  };
}

async function cleanupTemp(files) {
  await Promise.all((files || []).map((f) => fs.unlink(f.path).catch(() => {})));
}

module.exports = { uploader, cleanupTemp };
