const mongoose = require("mongoose");
const {
  Booking,
  Customer,
  Provider,
  Schedule,
  ServiceCompletion
} = require("../models");
const {
  BOOKING_STATUSES,
  SERVICE_COMPLETION_STATUSES,
  USER_ROLES
} = require("../constants/enums");
const { isAllowedProgressTransition } = require("../services/serviceProgressRules");

function getUserName(user) {
  if (!user) return "Customer";
  return [user.first_name, user.last_name].filter(Boolean).join(" ") || "Customer";
}

async function getAccountForRole(user, role, Model) {
  if (user.user_role !== role) return null;
  return Model.findOne({ user_id: user._id });
}

async function listMyProgress(req, res) {
  const provider = await getAccountForRole(req.user, USER_ROLES.PROVIDER, Provider);
  const customer = await getAccountForRole(req.user, USER_ROLES.CUSTOMER, Customer);
  const account = provider || customer;

  if (!account) {
    return res.status(403).json({ success: false, message: "A provider or customer profile is required." });
  }

  const ownerField = provider ? "provider_id" : "customer_id";
  const bookings = await Booking.find({ [ownerField]: account._id })
    .sort({ updated_at: -1 })
    .limit(100)
    .populate({ path: "service_id", select: "name" })
    .populate({
      path: "customer_id",
      select: "user_id profile_details",
      populate: { path: "user_id", select: "first_name last_name" }
    })
    .populate({
      path: "provider_id",
      select: "user_id",
      populate: { path: "user_id", select: "first_name last_name" }
    });

  const bookingIds = bookings.map((booking) => booking._id);
  const [completions, schedules] = await Promise.all([
    ServiceCompletion.find({ booking_id: { $in: bookingIds } }).lean(),
    Schedule.find({ booking_id: { $in: bookingIds } }).sort({ scheduled_start: -1 }).lean()
  ]);
  const completionByBooking = new Map(
    completions.map((completion) => [String(completion.booking_id), completion])
  );
  const scheduleByBooking = new Map();
  for (const schedule of schedules) {
    const key = String(schedule.booking_id);
    if (!scheduleByBooking.has(key)) scheduleByBooking.set(key, schedule);
  }

  const data = bookings.map((booking) => {
    const key = String(booking._id);
    const completion = completionByBooking.get(key) || null;
    const customerUser = booking.customer_id?.user_id;
    const providerUser = booking.provider_id?.user_id;
    return {
      id: key,
      booking_reference: booking.booking_reference,
      booking_status: booking.booking_status,
      service_name: booking.service_id?.name || "Service",
      customer_name: getUserName(customerUser),
      provider_name: getUserName(providerUser),
      customer_user_id: customerUser?._id || null,
      provider_user_id: providerUser?._id || null,
      service_location: booking.service_location || {},
      service_requirements: booking.service_requirements || null,
      scheduled_start: scheduleByBooking.get(key)?.scheduled_start || null,
      scheduled_end: scheduleByBooking.get(key)?.scheduled_end || null,
      total_amount: booking.total_amount,
      currency: booking.currency,
      completion: completion
        ? {
            current_status: completion.current_status,
            completion_confirmation: completion.completion_confirmation,
            completion_datetime: completion.completion_datetime,
            confirmed_by_customer_at: completion.confirmed_by_customer_at,
            completion_notes: completion.completion_notes,
            evidence_urls: completion.evidence_urls || [],
            safety_checklist: completion.safety_checklist || [],
            milestones: completion.milestones || []
          }
        : {
            current_status: booking.booking_status,
            completion_confirmation: false,
            completion_datetime: null,
            confirmed_by_customer_at: null,
            completion_notes: null,
            milestones: []
          }
    };
  });

  return res.status(200).json({ success: true, data });
}

async function updateProgress(req, res) {
  if (!mongoose.isValidObjectId(req.params.bookingId)) {
    return res.status(400).json({ success: false, message: "Invalid booking ID." });
  }

  const { status, note = "" } = req.body;
  if (typeof status !== "string" || typeof note !== "string" || note.length > 500) {
    return res.status(400).json({ success: false, message: "Provide a valid status and a note of at most 500 characters." });
  }

  const provider = await getAccountForRole(req.user, USER_ROLES.PROVIDER, Provider);
  if (!provider) {
    return res.status(403).json({ success: false, message: "A provider profile is required." });
  }

  const session = await mongoose.startSession();
  let updatedCompletion;
  let failure;
  try {
    await session.withTransaction(async () => {
      failure = null;
      const booking = await Booking.findOne({
        _id: req.params.bookingId,
        provider_id: provider._id
      }).session(session);
      if (!booking) {
        failure = { status: 404, message: "Booking not found." };
        return;
      }

      const currentStatus = booking.booking_status;
      if (!isAllowedProgressTransition(currentStatus, status)) {
        failure = {
          status: 409,
          message: `Cannot move service progress from "${currentStatus}" to "${status}".`
        };
        return;
      }

      const now = new Date();
      const fieldsToSet = { current_status: status };
      if (status === SERVICE_COMPLETION_STATUSES.IN_PROGRESS) {
        fieldsToSet.start_datetime = now;
      }
      if (status === SERVICE_COMPLETION_STATUSES.COMPLETED) {
        fieldsToSet.completion_datetime = now;
        fieldsToSet.completion_notes = note.trim() || null;
        fieldsToSet.completion_confirmation = false;
        fieldsToSet.review_eligibility = false;
      }

      updatedCompletion = await ServiceCompletion.findOneAndUpdate(
        { booking_id: booking._id },
        {
          $set: fieldsToSet,
          $push: {
            milestones: {
              status,
              note: note.trim() || null,
              updated_by: req.user._id,
              updated_at: now
            }
          },
          $setOnInsert: {
            provider_id: provider._id,
            customer_id: booking.customer_id,
            booking_id: booking._id
          }
        },
        {
          new: true,
          upsert: true,
          runValidators: true,
          setDefaultsOnInsert: true,
          session
        }
      );

      booking.booking_status = status;
      await booking.save({ session });
    });
  } finally {
    await session.endSession();
  }

  if (failure) {
    return res.status(failure.status).json({ success: false, message: failure.message });
  }

  return res.status(200).json({
    success: true,
    message: status === BOOKING_STATUSES.COMPLETED
      ? "Service marked complete. It is now waiting for customer confirmation."
      : "Service progress updated.",
    data: updatedCompletion
  });
}

async function confirmCompletion(req, res) {
  if (!mongoose.isValidObjectId(req.params.bookingId)) {
    return res.status(400).json({ success: false, message: "Invalid booking ID." });
  }

  const customer = await getAccountForRole(req.user, USER_ROLES.CUSTOMER, Customer);
  if (!customer) {
    return res.status(403).json({ success: false, message: "A customer profile is required." });
  }

  const booking = await Booking.findOne({
    _id: req.params.bookingId,
    customer_id: customer._id,
    booking_status: BOOKING_STATUSES.COMPLETED
  });
  if (!booking) {
    return res.status(404).json({ success: false, message: "Completed booking not found." });
  }

  const completion = await ServiceCompletion.findOneAndUpdate(
    {
      booking_id: booking._id,
      current_status: SERVICE_COMPLETION_STATUSES.COMPLETED,
      completion_confirmation: false
    },
    {
      $set: {
        completion_confirmation: true,
        confirmed_by_customer_at: new Date(),
        review_eligibility: true
      }
    },
    { new: true, runValidators: true }
  );

  if (!completion) {
    const existing = await ServiceCompletion.findOne({ booking_id: booking._id });
    if (existing?.completion_confirmation) {
      return res.status(409).json({ success: false, message: "Completion has already been confirmed." });
    }
    return res.status(409).json({ success: false, message: "The provider has not marked this service complete yet." });
  }

  return res.status(200).json({
    success: true,
    message: "Service completion confirmed.",
    data: completion
  });
}

module.exports = { listMyProgress, updateProgress, confirmCompletion };
