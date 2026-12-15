const path = require("path");

// Verification documents live here. This folder is NOT served statically.
const VERIFICATION_ROOT = path.join(process.cwd(), "private_uploads", "verification");

// Returns an absolute path inside VERIFICATION_ROOT, or null if the stored path escapes it.
function resolveVerificationPath(relativePath) {
  if (!relativePath) return null;
  const abs = path.resolve(VERIFICATION_ROOT, relativePath);
  return abs.startsWith(VERIFICATION_ROOT + path.sep) ? abs : null;
}

module.exports = { VERIFICATION_ROOT, resolveVerificationPath };