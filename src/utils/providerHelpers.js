const { AppError } = require("./authUtils");

function validationError(errors) {
  const err = new AppError(errors[0].message, 400, "VALIDATION_ERROR");
  err.errors = errors; // [{ field, message }]
  return err;
}

// Appends to Provider.status_history (ignored if the schema has no such field)
function pushHistory(provider, { type, from, to, reason, by, byName }) {
  if (!Array.isArray(provider.status_history)) return;
  provider.status_history.push({ type, from, to, reason: reason || undefined, by, by_name: byName, at: new Date() });
}

module.exports = { validationError, pushHistory };