
const mongoose = require("mongoose");

const Dispute = require("../models/Dispute");
const Booking = require("../models/Booking");
const Customer = require("../models/Customer");
const Provider = require("../models/Provider");
const Payment = require("../models/Payment");

const uploadEvidence = require("../utils/uploadDisputeEvidence");
const deleteEvidence = require("../utils/deleteDisputeEvidence");

const {
  USER_ROLES,
  DISPUTE_STATUSES,
  DISPUTE_CATEGORIES,
  DISPUTE_RESOLUTION_OUTCOMES,
  NOTIFICATION_EVENT_TYPES
} = require("../constants/enums");
const { notifySafely } = require("../services/notification.service");

async function notifyDisputeParty(profileModel, profileId, dispute, title, message) {
  await notifySafely(async () => {
    const profile = await profileModel.findById(profileId).select("user_id").lean();
    return {
      recipientId: profile?.user_id,
      eventType: NOTIFICATION_EVENT_TYPES.DISPUTE_UPDATE,
      relatedRecordId: String(dispute._id),
      title,
      message
    };
  }, "dispute");
}

async function notifyDisputeParties(dispute, title, message) {
  await Promise.all([
    notifyDisputeParty(Customer, dispute.customer_id, dispute, title, message),
    notifyDisputeParty(Provider, dispute.provider_id, dispute, title, message)
  ]);
}

const isAdmin = (user) =>
  user?.user_role === USER_ROLES.ADMIN;

const getParticipant = async (user) => {
  if (user.user_role === USER_ROLES.CUSTOMER) {
    return Customer.findOne({ user_id: user._id });
  }

  if (user.user_role === USER_ROLES.PROVIDER) {
    return Provider.findOne({ user_id: user._id });
  }

  return null;
};

const canAccessDispute = (dispute, user, participant) => {
  if (isAdmin(user)) return true;
  if (!participant) return false;

  if (user.user_role === USER_ROLES.CUSTOMER) {
    return dispute.customer_id.equals(participant._id);
  }

  if (user.user_role === USER_ROLES.PROVIDER) {
    return dispute.provider_id.equals(participant._id);
  }

  return false;
};

const addHistory = (dispute, user, action, description, previousStatus = null) => {
  dispute.history.push({
    action,
    previous_status: previousStatus,
    new_status: dispute.status,
    performed_by: user._id,
    performed_by_role: user.user_role,
    description
  });
};

// CUSTOMER / PROVIDER: CREATE DISPUTE
exports.createDispute = async (req, res, next) => {
  try {
    const { booking_id, category, title, description } = req.body;

    if (!mongoose.isValidObjectId(booking_id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking ID."
      });
    }

    if (!Object.values(DISPUTE_CATEGORIES).includes(category)) {
      return res.status(400).json({
        success: false,
        message: "Invalid dispute category."
      });
    }

    if (!title?.trim() || !description?.trim()) {
      return res.status(400).json({
        success: false,
        message: "Title and description are required."
      });
    }

    if (
      ![USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER].includes(req.user.user_role)
    ) {
      return res.status(403).json({
        success: false,
        message: "Only customers and providers can raise disputes."
      });
    }

    const participant = await getParticipant(req.user);

    if (!participant) {
      return res.status(404).json({
        success: false,
        message: "Customer or provider profile not found."
      });
    }

    const booking = await Booking.findById(booking_id);

    if (!booking) {
      return res.status(404).json({
        success: false,
        message: "Booking not found."
      });
    }

    const isBookingParticipant =
      req.user.user_role === USER_ROLES.CUSTOMER
        ? booking.customer_id.equals(participant._id)
        : booking.provider_id.equals(participant._id);

    if (!isBookingParticipant) {
      return res.status(403).json({
        success: false,
        message: "You cannot raise a dispute for this booking."
      });
    }

    const payment = await Payment.findOne({
      booking_id: booking._id
    }).sort({ created_at: -1 });

    const dispute = await Dispute.create({
      booking_id: booking._id,
      service_id: booking.service_id,
      customer_id: booking.customer_id,
      provider_id: booking.provider_id,
      payment_id: payment?._id || null,
      raised_by: req.user._id,
      raised_by_role: req.user.user_role,
      category,
      title: title.trim(),
      description: description.trim(),
      status: DISPUTE_STATUSES.SUBMITTED,
      history: [{
        action: "DISPUTE_CREATED",
        new_status: DISPUTE_STATUSES.SUBMITTED,
        performed_by: req.user._id,
        performed_by_role: req.user.user_role,
        description: "Dispute submitted successfully."
      }]
    });

    const recipientModel = req.user.user_role === USER_ROLES.CUSTOMER ? Provider : Customer;
    const recipientProfileId = req.user.user_role === USER_ROLES.CUSTOMER
      ? dispute.provider_id
      : dispute.customer_id;
    await notifyDisputeParty(
      recipientModel,
      recipientProfileId,
      dispute,
      "A dispute was opened",
      "A dispute was submitted for a booking you are involved in."
    );

    return res.status(201).json({
      success: true,
      message: "Dispute created successfully.",
      data: dispute
    });
  } catch (error) {
    next(error);
  }
};

// CUSTOMER / PROVIDER: GET MY DISPUTES
exports.getMyDisputes = async (req, res, next) => {
  try {
    const participant = await getParticipant(req.user);

    if (!participant) {
      return res.status(404).json({
        success: false,
        message: "Customer or provider profile not found."
      });
    }

    const filter =
      req.user.user_role === USER_ROLES.CUSTOMER
        ? { customer_id: participant._id }
        : { provider_id: participant._id };

    if (req.query.status) {
      filter.status = req.query.status;
    }

    if (req.query.direction && !["raised_by_me", "raised_against_me"].includes(req.query.direction)) {
      return res.status(400).json({
        success: false,
        message: "Invalid dispute direction."
      });
    }

    if (req.query.direction === "raised_by_me") {
      filter.raised_by = req.user._id;
    } else if (req.query.direction === "raised_against_me") {
      filter.raised_by = { $ne: req.user._id };
    }

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const [disputes, total] = await Promise.all([
      Dispute.find(filter)
        .populate("booking_id")
        .populate("service_id")
        .sort({ created_at: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),

      Dispute.countDocuments(filter)
    ]);

    return res.status(200).json({
      success: true,
      data: disputes,
      pagination: {
        total,
        page,
        limit,
        total_pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    next(error);
  }
};

// GET ONE DISPUTE
exports.getDisputeById = async (req, res, next) => {
  try {
    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    })
      .populate("booking_id")
      .populate("service_id")
      .populate("customer_id")
      .populate("provider_id")
      .populate("raised_by", "first_name last_name email")
      .populate("assigned_reviewer", "first_name last_name email");

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    const participant = isAdmin(req.user)
      ? null
      : await getParticipant(req.user);

    if (!canAccessDispute(dispute, req.user, participant)) {
      return res.status(403).json({
        success: false,
        message: "You cannot access this dispute."
      });
    }

    const result = dispute.toObject();

    // Internal investigation notes must never be visible to participants.
    if (!isAdmin(req.user)) {
      result.investigation?.internal_notes?.forEach((note) => {
        delete note.admin_id;
      });

      delete result.investigation?.internal_notes;
    }

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
};

// CUSTOMER / PROVIDER: UPLOAD EVIDENCE
exports.addDisputeEvidence = async (req, res, next) => {
  const uploadedAssets = [];

  try {
    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    });

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    const participant = isAdmin(req.user)
      ? null
      : await getParticipant(req.user);

    if (!canAccessDispute(dispute, req.user, participant)) {
      return res.status(403).json({
        success: false,
        message: "You cannot upload evidence to this dispute."
      });
    }

    if (dispute.status === DISPUTE_STATUSES.CLOSED) {
      return res.status(400).json({
        success: false,
        message: "Closed disputes cannot receive new evidence."
      });
    }

    if (!req.files?.length) {
      return res.status(400).json({
        success: false,
        message: "Please select at least one file."
      });
    }

    for (const file of req.files) {
      const result = await uploadEvidence(file, dispute._id.toString());
      uploadedAssets.push(result);

      dispute.evidence.push({
        ...result,
        uploaded_by: req.user._id,
        uploaded_by_role: req.user.user_role,
        description: req.body.description || ""
      });
    }

    addHistory(
      dispute,
      req.user,
      "EVIDENCE_UPLOADED",
      `${req.files.length} evidence file(s) uploaded.`
    );

    await dispute.save();

    return res.status(201).json({
      success: true,
      message: "Evidence uploaded successfully.",
      data: dispute.evidence
    });
  } catch (error) {
    // Clean up Cloudinary assets if the database save fails.
    await Promise.allSettled(
      uploadedAssets.map((asset) =>
        deleteEvidence(asset.public_id, asset.resource_type)
      )
    );

    next(error);
  }
};

// ADMIN: GET ALL DISPUTES
exports.getAllDisputes = async (req, res, next) => {
  try {
    const filter = {};

    if (req.query.status) filter.status = req.query.status;
    if (req.query.category) filter.category = req.query.category;
    if (req.query.priority) filter.priority = req.query.priority;

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const [disputes, total] = await Promise.all([
      Dispute.find(filter)
        .populate("booking_id")
        .populate("customer_id")
        .populate("provider_id")
        .populate("raised_by", "first_name last_name email")
        .populate("assigned_reviewer", "first_name last_name")
        .sort({ created_at: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),

      Dispute.countDocuments(filter)
    ]);

    return res.status(200).json({
      success: true,
      data: disputes,
      pagination: {
        total,
        page,
        limit,
        total_pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    next(error);
  }
};

// ADMIN: ASSIGN REVIEWER
exports.assignDisputeReviewer = async (req, res, next) => {
  try {
    const { admin_id } = req.body;

    if (!mongoose.isValidObjectId(admin_id)) {
      return res.status(400).json({
        success: false,
        message: "Valid admin ID is required."
      });
    }

    const User = require("../models/User");

    const reviewer = await User.findOne({
      _id: admin_id,
      user_role: USER_ROLES.ADMIN
    });

    if (!reviewer) {
      return res.status(404).json({
        success: false,
        message: "Administrator not found."
      });
    }

    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    });

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    if (dispute.status === DISPUTE_STATUSES.CLOSED) {
      return res.status(400).json({
        success: false,
        message: "Closed disputes cannot be reassigned."
      });
    }

    dispute.assigned_reviewer = reviewer._id;

    addHistory(
      dispute,
      req.user,
      "REVIEWER_ASSIGNED",
      `Dispute assigned to ${reviewer.first_name} ${reviewer.last_name}.`
    );

    await dispute.save();

    return res.status(200).json({
      success: true,
      message: "Reviewer assigned successfully.",
      data: dispute
    });
  } catch (error) {
    next(error);
  }
};

// ADMIN: UPDATE STATUS
exports.updateDisputeStatus = async (req, res, next) => {
  try {
    const { status } = req.body;

    if (!Object.values(DISPUTE_STATUSES).includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid dispute status."
      });
    }

    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    });

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    const transitions = {
      [DISPUTE_STATUSES.SUBMITTED]: [
        DISPUTE_STATUSES.UNDER_REVIEW
      ],
      [DISPUTE_STATUSES.UNDER_REVIEW]: [
        DISPUTE_STATUSES.IN_INVESTIGATION,
        DISPUTE_STATUSES.ESCALATED,
        DISPUTE_STATUSES.RESOLVED
      ],
      [DISPUTE_STATUSES.IN_INVESTIGATION]: [
        DISPUTE_STATUSES.ESCALATED,
        DISPUTE_STATUSES.RESOLVED
      ],
      [DISPUTE_STATUSES.ESCALATED]: [
        DISPUTE_STATUSES.IN_INVESTIGATION,
        DISPUTE_STATUSES.RESOLVED
      ],
      [DISPUTE_STATUSES.RESOLVED]: [
        DISPUTE_STATUSES.CLOSED
      ],
      [DISPUTE_STATUSES.CLOSED]: []
    };

    if (!transitions[dispute.status]?.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot change status from ${dispute.status} to ${status}.`
      });
    }

    const previousStatus = dispute.status;
    dispute.status = status;

    if (status === DISPUTE_STATUSES.IN_INVESTIGATION) {
      dispute.investigation.started_at ||= new Date();
    }

    if (status === DISPUTE_STATUSES.RESOLVED) {
      dispute.investigation.completed_at = new Date();
    }

    addHistory(
      dispute,
      req.user,
      "STATUS_UPDATED",
      req.body.description || `Status changed to ${status}.`,
      previousStatus
    );

    await dispute.save();
    await notifyDisputeParties(
      dispute,
      status === DISPUTE_STATUSES.RESOLVED ? "Dispute resolved" : "Dispute status updated",
      status === DISPUTE_STATUSES.RESOLVED
        ? "A dispute you are involved in has been resolved."
        : `The dispute status is now ${status}.`
    );

    return res.status(200).json({
      success: true,
      message: "Dispute status updated successfully.",
      data: dispute
    });
  } catch (error) {
    next(error);
  }
};

// ADMIN: ADD PRIVATE INVESTIGATION NOTE
exports.addInvestigationNote = async (req, res, next) => {
  try {
    const { note } = req.body;

    if (!note?.trim()) {
      return res.status(400).json({
        success: false,
        message: "Investigation note is required."
      });
    }

    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    });

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    if (dispute.status === DISPUTE_STATUSES.CLOSED) {
      return res.status(400).json({
        success: false,
        message: "Cannot add notes to a closed dispute."
      });
    }

    dispute.investigation.internal_notes.push({
      admin_id: req.user._id,
      note: note.trim()
    });

    addHistory(
      dispute,
      req.user,
      "INVESTIGATION_NOTE_ADDED",
      "A private investigation note was added."
    );

    await dispute.save();

    return res.status(201).json({
      success: true,
      message: "Investigation note added successfully."
    });
  } catch (error) {
    next(error);
  }
};

// ADMIN: RECORD INVESTIGATION FINDINGS
exports.recordInvestigationFindings = async (req, res, next) => {
  try {
    const { findings } = req.body;

    if (!findings?.trim()) {
      return res.status(400).json({
        success: false,
        message: "Investigation findings are required."
      });
    }

    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    });

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    if (dispute.status === DISPUTE_STATUSES.CLOSED) {
      return res.status(400).json({
        success: false,
        message: "Closed disputes cannot be updated."
      });
    }

    dispute.investigation.findings = findings.trim();

    addHistory(
      dispute,
      req.user,
      "INVESTIGATION_FINDINGS_RECORDED",
      "Investigation findings updated."
    );

    await dispute.save();

    return res.status(200).json({
      success: true,
      message: "Investigation findings saved.",
      data: dispute.investigation.findings
    });
  } catch (error) {
    next(error);
  }
};

// ADMIN: RESOLVE DISPUTE
exports.resolveDispute = async (req, res, next) => {
  try {
    const { outcome, description, corrective_action } = req.body;

    if (!Object.values(DISPUTE_RESOLUTION_OUTCOMES).includes(outcome)) {
      return res.status(400).json({
        success: false,
        message: "Invalid resolution outcome."
      });
    }

    if (!description?.trim()) {
      return res.status(400).json({
        success: false,
        message: "Resolution description is required."
      });
    }

    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    });

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    if (
      ![
        DISPUTE_STATUSES.UNDER_REVIEW,
        DISPUTE_STATUSES.IN_INVESTIGATION,
        DISPUTE_STATUSES.ESCALATED
      ].includes(dispute.status)
    ) {
      return res.status(400).json({
        success: false,
        message: "This dispute cannot be resolved in its current status."
      });
    }

    const previousStatus = dispute.status;

    dispute.resolution = {
      ...dispute.resolution.toObject(),
      outcome,
      description: description.trim(),
      corrective_action: corrective_action || "",
      resolved_by: req.user._id,
      resolved_at: new Date(),
      financial_adjustment: {
        type: "None",
        adjustment_reference: null
      }
    };

    dispute.status = DISPUTE_STATUSES.RESOLVED;

    dispute.investigation.completed_at = new Date();

    addHistory(
      dispute,
      req.user,
      "DISPUTE_RESOLVED",
      `Dispute resolved: ${outcome}.`,
      previousStatus
    );

    await dispute.save();
    await notifyDisputeParties(
      dispute,
      "Dispute resolved",
      "A dispute you are involved in has been resolved."
    );

    return res.status(200).json({
      success: true,
      message: "Dispute resolved successfully.",
      data: dispute
    });
  } catch (error) {
    next(error);
  }
};

// ADMIN: CLOSE DISPUTE
exports.closeDispute = async (req, res, next) => {
  try {
    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    });

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    if (dispute.status !== DISPUTE_STATUSES.RESOLVED) {
      return res.status(400).json({
        success: false,
        message: "Only resolved disputes can be closed."
      });
    }

    const previousStatus = dispute.status;

    dispute.status = DISPUTE_STATUSES.CLOSED;
    dispute.closed_at = new Date();
    dispute.closed_by = req.user._id;

    addHistory(
      dispute,
      req.user,
      "DISPUTE_CLOSED",
      "Dispute closed by administrator.",
      previousStatus
    );

    await dispute.save();
    await notifyDisputeParties(
      dispute,
      "Dispute closed",
      "A dispute you are involved in has been closed."
    );

    return res.status(200).json({
      success: true,
      message: "Dispute closed successfully.",
      data: dispute
    });
  } catch (error) {
    next(error);
  }
};

// ADMIN: REQUEST INFORMATION
exports.requestAdditionalInformation = async (req, res, next) => {
  try {
    const { requested_from, message } = req.body;

    if (!mongoose.isValidObjectId(requested_from) || !message?.trim()) {
      return res.status(400).json({
        success: false,
        message: "A valid recipient and message are required."
      });
    }

    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    });

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    const recipientIsParticipant =
      dispute.customer_id.equals(requested_from) ||
      dispute.provider_id.equals(requested_from);

    if (!recipientIsParticipant) {
      return res.status(400).json({
        success: false,
        message: "Recipient must belong to this dispute."
      });
    }

    const Customer = require("../models/Customer");
    const Provider = require("../models/Provider");

    const customer = await Customer.findById(dispute.customer_id);
    const provider = await Provider.findById(dispute.provider_id);

    const recipientRole = dispute.customer_id.equals(requested_from)
      ? USER_ROLES.CUSTOMER
      : USER_ROLES.PROVIDER;

    const recipientProfile =
      recipientRole === USER_ROLES.CUSTOMER ? customer : provider;

    dispute.investigation.information_requests.push({
      requested_from: recipientProfile.user_id,
      requested_from_role: recipientRole,
      message: message.trim(),
      requested_by: req.user._id
    });

    addHistory(
      dispute,
      req.user,
      "ADDITIONAL_INFORMATION_REQUESTED",
      `Additional information requested from ${recipientRole}.`
    );

    await dispute.save();
    await notifySafely({
      recipientId: recipientProfile.user_id,
      eventType: NOTIFICATION_EVENT_TYPES.DISPUTE_UPDATE,
      relatedRecordId: String(dispute._id),
      title: "Additional information requested",
      message: "Please review your dispute for an information request."
    }, "dispute");

    return res.status(201).json({
      success: true,
      message: "Information request created."
    });
  } catch (error) {
    next(error);
  }
};

// CUSTOMER / PROVIDER: RESPOND TO INFORMATION REQUEST
exports.submitInformationResponse = async (req, res, next) => {
  try {
    const { request_id, response } = req.body;

    if (!mongoose.isValidObjectId(request_id) || !response?.trim()) {
      return res.status(400).json({
        success: false,
        message: "Request ID and response are required."
      });
    }

    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    });

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    const participant = await getParticipant(req.user);

    if (!canAccessDispute(dispute, req.user, participant)) {
      return res.status(403).json({
        success: false,
        message: "You cannot respond to this dispute."
      });
    }

    const request = dispute.investigation.information_requests.id(request_id);

    if (!request || !request.requested_from.equals(req.user._id)) {
      return res.status(404).json({
        success: false,
        message: "Information request not found for your account."
      });
    }

    if (request.responded_at) {
      return res.status(409).json({
        success: false,
        message: "This information request has already been answered."
      });
    }

    request.response = response.trim();
    request.responded_at = new Date();

    addHistory(
      dispute,
      req.user,
      "INFORMATION_RESPONSE_SUBMITTED",
      "A response to an information request was submitted."
    );

    await dispute.save();

    return res.status(200).json({
      success: true,
      message: "Information response submitted."
    });
  } catch (error) {
    next(error);
  }
};

// GET DISPUTE HISTORY
exports.getDisputeHistory = async (req, res, next) => {
  try {
    const dispute = await Dispute.findOne({
      dispute_reference: req.params.disputeId
    }).populate("history.performed_by", "first_name last_name");

    if (!dispute) {
      return res.status(404).json({
        success: false,
        message: "Dispute not found."
      });
    }

    const participant = isAdmin(req.user)
      ? null
      : await getParticipant(req.user);

    if (!canAccessDispute(dispute, req.user, participant)) {
      return res.status(403).json({
        success: false,
        message: "You cannot access this history."
      });
    }

    return res.status(200).json({
      success: true,
      data: dispute.history
    });
  } catch (error) {
    next(error);
  }
};

// ADMIN: DISPUTE STATISTICS
exports.getDisputeStatistics = async (req, res, next) => {
  try {
    const statistics = await Dispute.aggregate([
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 }
        }
      }
    ]);

    const total = await Dispute.countDocuments();

    return res.status(200).json({
      success: true,
      total,
      by_status: statistics
    });
  } catch (error) {
    next(error);
  }
};
