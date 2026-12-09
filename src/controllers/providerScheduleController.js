
const scheduleService = require("../services/providerScheduleService");

// Get logged-in provider ID
const getProviderId = (req) => {
  return req.user.id || req.user._id;
};

// CREATE SCHEDULE
exports.createSchedule = async (req, res) => {
  try {
    const schedule = await scheduleService.createSchedule(
      getProviderId(req),
      req.body
    );

    return res.status(201).json({
      success: true,
      message: "Work schedule created successfully.",
      data: schedule,
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};

// PROVIDER: GET MY SCHEDULES
exports.getMySchedules = async (req, res) => {
  try {
    const schedules = await scheduleService.getMySchedules(
      getProviderId(req)
    );

    return res.status(200).json({
      success: true,
      count: schedules.length,
      data: schedules,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// CUSTOMER: GET A PROVIDER'S BLOCKED SCHEDULES
exports.getProviderSchedules = async (req, res) => {
  try {
    const schedules = await scheduleService.getProviderSchedules(
      req.params.providerId
    );

    return res.status(200).json({
      success: true,
      count: schedules.length,
      data: schedules,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// UPDATE SCHEDULE
exports.updateSchedule = async (req, res) => {
  try {
    const schedule = await scheduleService.updateSchedule(
      getProviderId(req),
      req.params.scheduleId,
      req.body
    );

    return res.status(200).json({
      success: true,
      message: "Work schedule updated successfully.",
      data: schedule,
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};

// DELETE SCHEDULE
exports.deleteSchedule = async (req, res) => {
  try {
    await scheduleService.deleteSchedule(
      getProviderId(req),
      req.params.scheduleId
    );

    return res.status(200).json({
      success: true,
      message: "Work schedule deleted successfully.",
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};
