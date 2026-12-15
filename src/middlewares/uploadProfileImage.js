const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { AppError } = require("../utils/authUtils");

// Profile photo upload (JPG/PNG, max 2MB) into uploads/<folder>/, served at /uploads/<folder>/<file>
function createImageUpload(folder) {
  const DIR = path.join(process.cwd(), "uploads", folder);
  fs.mkdirSync(DIR, { recursive: true });

  const upload = multer({
    storage: multer.diskStorage({
      destination: DIR,
      filename: (req, file, cb) => cb(null, `${req.user._id}-${Date.now()}${path.extname(file.originalname).toLowerCase()}`)
    }),
    limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
    fileFilter: (req, file, cb) =>
      ["image/jpeg", "image/png"].includes(file.mimetype) ? cb(null, true) : cb(new Error("INVALID_TYPE"))
  });

  return function uploadImage(req, res, next) {
    upload.single("photo")(req, res, (err) => {
      if (!err) return next();
      if (err.code === "LIMIT_FILE_SIZE") return next(new AppError("Photo must be 2MB or smaller.", 400, "PHOTO_TOO_LARGE"));
      if (err.message === "INVALID_TYPE") return next(new AppError("Upload a JPG or PNG image.", 400, "INVALID_PHOTO_TYPE"));
      return next(err);
    });
  };
}

const uploadProfileImage = createImageUpload("providers"); // providers (unchanged)
const uploadCustomerImage = createImageUpload("customers");

module.exports = { uploadProfileImage, uploadCustomerImage, createImageUpload };