const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { AppError } = require("../utils/authUtils");
const { VERIFICATION_ROOT } = require("../utils/privateStorage");

const FIELDS = ["nic_front", "nic_back", "proof_of_address", "business_license", "certificates", "selfie"];
const ALLOWED_TYPES = ["image/jpeg", "image/png", "application/pdf"];

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(VERIFICATION_ROOT, String(req.user._id));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) =>
      cb(null, `${file.fieldname}-${Date.now()}${path.extname(file.originalname).toLowerCase()}`)
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: FIELDS.length }, // 5MB each
  fileFilter: (req, file, cb) =>
    FIELDS.includes(file.fieldname) && ALLOWED_TYPES.includes(file.mimetype)
      ? cb(null, true)
      : cb(new Error("INVALID_TYPE"))
}).fields(FIELDS.map((name) => ({ name, maxCount: 1 })));

function uploadVerificationDocs(req, res, next) {
  upload(req, res, (err) => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") return next(new AppError("Each document must be 5MB or smaller.", 400, "DOCUMENT_TOO_LARGE"));
    if (err.message === "INVALID_TYPE" || err.code === "LIMIT_UNEXPECTED_FILE")
      return next(new AppError("Upload JPG, PNG or PDF files only.", 400, "INVALID_DOCUMENT_TYPE"));
    return next(err);
  });
}

module.exports = { uploadVerificationDocs };