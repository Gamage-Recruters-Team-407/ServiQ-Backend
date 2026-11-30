// services/availabilityService.js
const mongoose = require("mongoose");
const Availability = require("../models/Provavailability");

const { TIME_REGEX, DATE_REGEX } = Availability;
const TIMEZONE = process.env.APP_TIMEZONE || "Asia/Colombo";

// ---------- helpers ----------

const createError = (statusCode, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

// Today's date as YYYY-MM-DD in the app timezone
const todayString = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(new Date());

const isRealDate = (value) => {
  if (!DATE_REGEX.test(value || "")) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

function validateSlot({ date, startTime, endTime }) {
  if (!isRealDate(date)) {
    throw createError(400, "Date must be a valid date in YYYY-MM-DD format");
  }
  if (date < todayString()) {
    throw createError(400, "Date cannot be in the past");
  }
  if (!TIME_REGEX.test(startTime || "") || !TIME_REGEX.test(endTime || "")) {
    throw createError(400, "Start and end time must be in HH:mm (24h) format");
  }
  if (startTime >= endTime) {
    throw createError(400, "Start time must be before end time");
  }
}

// Throws if the provider already has an overlapping slot on the same date
async function assertNoOverlap({ providerId, date, startTime, endTime, excludeId }) {
  const query = {
    provider: providerId,
    date,
    startTime: { $lt: endTime },
    endTime: { $gt: startTime },
  };
  if (excludeId) query._id = { $ne: excludeId };

  const clash = await Availability.findOne(query).lean();
  if (clash) {
    throw createError(
      409,
      `Overlaps with an existing slot on ${date} (${clash.startTime}-${clash.endTime})`
    );
  }
}

function assertValidId(id, label = "id") {
  if (!mongoose.isValidObjectId(id)) {
    throw createError(400, `Invalid ${label}`);
  }
}

// ---------- provider operations ----------

async function createAvailability(providerId, data) {
  const { date, startTime, endTime, note } = data;
  validateSlot({ date, startTime, endTime });
  await assertNoOverlap({ providerId, date, startTime, endTime });

  return Availability.create({ provider: providerId, date, startTime, endTime, note });
}

async function getMyAvailability(providerId, { from, to, includePast } = {}) {
  const filter = { provider: providerId };
  const dateFilter = {};

  if (!includePast) dateFilter.$gte = todayString();
  if (from) {
    if (!isRealDate(from)) throw createError(400, "from must be YYYY-MM-DD");
    dateFilter.$gte = from;
  }
  if (to) {
    if (!isRealDate(to)) throw createError(400, "to must be YYYY-MM-DD");
    dateFilter.$lte = to;
  }
  if (Object.keys(dateFilter).length) filter.date = dateFilter;

  return Availability.find(filter).sort({ date: 1, startTime: 1 });
}

async function updateAvailability(providerId, id, data) {
  assertValidId(id);

  const slot = await Availability.findOne({ _id: id, provider: providerId });
  if (!slot) throw createError(404, "Availability not found");

  const next = {
    date: data.date !== undefined ? data.date : slot.date,
    startTime: data.startTime !== undefined ? data.startTime : slot.startTime,
    endTime: data.endTime !== undefined ? data.endTime : slot.endTime,
  };
  validateSlot(next);
  await assertNoOverlap({ providerId, ...next, excludeId: slot._id });

  slot.date = next.date;
  slot.startTime = next.startTime;
  slot.endTime = next.endTime;
  if (data.note !== undefined) slot.note = data.note;
  if (data.isActive !== undefined) slot.isActive = !!data.isActive;

  return slot.save();
}

async function deleteAvailability(providerId, id) {
  assertValidId(id);
  const deleted = await Availability.findOneAndDelete({ _id: id, provider: providerId });
  if (!deleted) throw createError(404, "Availability not found");
  return deleted;
}

// ---------- public operations (all users) ----------

// Active, upcoming slots. Optional filters: providerId, from, to
async function getPublicAvailability({ providerId, from, to } = {}) {
  const filter = { isActive: true, date: { $gte: todayString() } };

  if (providerId) {
    assertValidId(providerId, "provider id");
    filter.provider = providerId;
  }
  if (from) {
    if (!isRealDate(from)) throw createError(400, "from must be YYYY-MM-DD");
    if (from > filter.date.$gte) filter.date.$gte = from;
  }
  if (to) {
    if (!isRealDate(to)) throw createError(400, "to must be YYYY-MM-DD");
    filter.date.$lte = to;
  }

  return Availability.find(filter).sort({ date: 1, startTime: 1 });
}

module.exports = {
  createAvailability,
  getMyAvailability,
  updateAvailability,
  deleteAvailability,
  getPublicAvailability,
};