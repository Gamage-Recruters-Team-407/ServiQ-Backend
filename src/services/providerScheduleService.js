
const ProviderSchedule = require("../models/ProviderSchedule");

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const validateSchedule = (data) => {
  const {
    date,
    fullDay,
    startTime,
    endTime,
    location,
  } = data;

  if (!date || !DATE_REGEX.test(date)) {
    throw new Error("Invalid date. Use YYYY-MM-DD.");
  }

  const parsedDate = new Date(`${date}T00:00:00.000Z`);

  if (
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== date
  ) {
    throw new Error("Invalid calendar date.");
  }

  if (!location || !location.trim()) {
    throw new Error("Work location is required.");
  }

  if (typeof fullDay !== "boolean") {
    throw new Error("fullDay must be true or false.");
  }

  if (!fullDay) {
    if (
      !startTime ||
      !endTime ||
      !TIME_REGEX.test(startTime) ||
      !TIME_REGEX.test(endTime)
    ) {
      throw new Error("Valid startTime and endTime are required.");
    }

    if (startTime >= endTime) {
      throw new Error("End time must be later than start time.");
    }
  }
};

const checkOverlap = async (
  providerId,
  date,
  fullDay,
  startTime,
  endTime,
  excludeId = null
) => {
  const query = {
    provider: providerId,
    date,
  };

  if (excludeId) {
    query._id = { $ne: excludeId };
  }

  if (fullDay) {
    const existing = await ProviderSchedule.findOne(query);

    if (existing) {
      throw new Error("This date already has a blocked schedule.");
    }

    return;
  }

  query.$or = [
    { fullDay: true },
    {
      startTime: { $lt: endTime },
      endTime: { $gt: startTime },
    },
  ];

  const existing = await ProviderSchedule.findOne(query);

  if (existing) {
    throw new Error("This schedule overlaps with another blocked schedule.");
  }
};

// CREATE
const createSchedule = async (providerId, data) => {
  validateSchedule(data);

  const {
    date,
    fullDay,
    startTime,
    endTime,
  } = data;

  await checkOverlap(
    providerId,
    date,
    fullDay,
    startTime,
    endTime
  );

  return await ProviderSchedule.create({
    provider: providerId,
    date,
    fullDay,
    startTime: fullDay ? null : startTime,
    endTime: fullDay ? null : endTime,
    location: data.location.trim(),
    reason: data.reason || "",
  });
};

// GET PROVIDER SCHEDULES
const getMySchedules = async (providerId) => {
  return await ProviderSchedule.find({
    provider: providerId,
  }).sort({ date: 1, startTime: 1 });
};

// GET SCHEDULES FOR CUSTOMERS
const getProviderSchedules = async (providerId) => {
  return await ProviderSchedule.find({
    provider: providerId,
  })
    .select("date fullDay startTime endTime location reason")
    .sort({ date: 1, startTime: 1 });
};

// UPDATE
const updateSchedule = async (providerId, scheduleId, data) => {
  validateSchedule(data);

  const schedule = await ProviderSchedule.findOne({
    _id: scheduleId,
    provider: providerId,
  });

  if (!schedule) {
    throw new Error("Schedule not found.");
  }

  await checkOverlap(
    providerId,
    data.date,
    data.fullDay,
    data.startTime,
    data.endTime,
    scheduleId
  );

  schedule.date = data.date;
  schedule.fullDay = data.fullDay;
  schedule.startTime = data.fullDay ? null : data.startTime;
  schedule.endTime = data.fullDay ? null : data.endTime;
  schedule.location = data.location.trim();
  schedule.reason = data.reason || "";

  await schedule.save();

  return schedule;
};

// DELETE
const deleteSchedule = async (providerId, scheduleId) => {
  const schedule = await ProviderSchedule.findOneAndDelete({
    _id: scheduleId,
    provider: providerId,
  });

  if (!schedule) {
    throw new Error("Schedule not found.");
  }

  return schedule;
};

module.exports = {
  createSchedule,
  getMySchedules,
  getProviderSchedules,
  updateSchedule,
  deleteSchedule,
};
