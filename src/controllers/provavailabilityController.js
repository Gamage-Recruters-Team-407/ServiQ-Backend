// controllers/availabilityController.js
const availabilityService = require("../services/provavailabilityService");

const handleError = (res, err) => {
  if (err.name === "ValidationError") {
    return res.status(400).json({ success: false, message: err.message });
  }
  const status = err.statusCode || 500;
  if (status === 500) console.error(err);
  res.status(status).json({
    success: false,
    message: status === 500 ? "Server error" : err.message,
  });
};

// POST /api/availability/me
exports.createAvailability = async (req, res) => {
  try {
    const slot = await availabilityService.createAvailability(req.user._id, req.body);
    res.status(201).json({ success: true, message: "Availability added", data: slot });
  } catch (err) {
    handleError(res, err);
  }
};

// GET /api/availability/me?from=&to=&includePast=true
exports.getMyAvailability = async (req, res) => {
  try {
    const { from, to, includePast } = req.query;
    const slots = await availabilityService.getMyAvailability(req.user._id, {
      from,
      to,
      includePast: includePast === "true",
    });
    res.json({ success: true, count: slots.length, data: slots });
  } catch (err) {
    handleError(res, err);
  }
};

// PUT /api/availability/me/:id
exports.updateAvailability = async (req, res) => {
  try {
    const slot = await availabilityService.updateAvailability(
      req.user._id,
      req.params.id,
      req.body
    );
    res.json({ success: true, message: "Availability updated", data: slot });
  } catch (err) {
    handleError(res, err);
  }
};

// DELETE /api/availability/me/:id
exports.deleteAvailability = async (req, res) => {
  try {
    await availabilityService.deleteAvailability(req.user._id, req.params.id);
    res.json({ success: true, message: "Availability deleted" });
  } catch (err) {
    handleError(res, err);
  }
};

// GET /api/availability?providerId=&from=&to=   (public)
exports.getPublicAvailability = async (req, res) => {
  try {
    const { providerId, from, to } = req.query;
    const slots = await availabilityService.getPublicAvailability({ providerId, from, to });
    res.json({ success: true, count: slots.length, data: slots });
  } catch (err) {
    handleError(res, err);
  }
};

// GET /api/availability/provider/:providerId   (public)
exports.getProviderAvailability = async (req, res) => {
  try {
    const { from, to } = req.query;
    const slots = await availabilityService.getPublicAvailability({
      providerId: req.params.providerId,
      from,
      to,
    });
    res.json({ success: true, count: slots.length, data: slots });
  } catch (err) {
    handleError(res, err);
  }
};