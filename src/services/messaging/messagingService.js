const mongoose = require("mongoose");
const AppError = require("../../utils/AppError");
const {
  BOOKING_STATUSES,
  COMMUNICATION_STATUSES,
  USER_ROLES
} = require("../../constants/enums");
const { MESSAGE_REACTIONS } = require("../../constants/messageReactions");
const { Communication, Provider, User } = require("../../models");
const { resolveBookingParticipants } = require("./bookingParticipantService");

const MESSAGING_BOOKING_STATUSES = new Set([
  BOOKING_STATUSES.ACCEPTED,
  BOOKING_STATUSES.CONFIRMED
]);

function isMessagingAvailable(bookingStatus) {
  return MESSAGING_BOOKING_STATUSES.has(bookingStatus);
}

function assertCanViewConversation(bookingStatus) {
  if (!isMessagingAvailable(bookingStatus)) {
    throw new AppError("Messaging is available for accepted or confirmed bookings", 409, "MESSAGING_NOT_CONFIRMED");
  }
}

function toMessageDTO(message) {
  return {
    id: String(message._id),
    booking_id: String(message.booking_id),
    sender_id: String(message.sender_id),
    recipient_id: String(message.recipient_id),
    content: message.content,
    reply_to_id: message.reply_to_id ? String(message.reply_to_id) : null,
    reactions: (message.reactions || []).map((reaction) => ({
      user_id: String(reaction.user_id),
      emoji: reaction.emoji
    })),
    communication_status: message.communication_status,
    sent_at: message.sent_at,
    read_at: message.read_at || null
  };
}

function createMessagingService(dependencies = {}) {
  const CommunicationModel = dependencies.Communication || Communication;
  const ProviderModel = dependencies.Provider || Provider;
  const UserModel = dependencies.User || User;
  const resolveParticipants = dependencies.resolveBookingParticipants || resolveBookingParticipants;

  async function getConversations({ userId, userRole }, { limit = 20 } = {}) {
    const userObjectId = new mongoose.Types.ObjectId(userId);
    const rows = await CommunicationModel.aggregate([
      {
        $match: {
          booking_id: { $ne: null },
          $or: [{ sender_id: userObjectId }, { recipient_id: userObjectId }]
        }
      },
      { $sort: { sent_at: -1, _id: -1 } },
      {
        $group: {
          _id: "$booking_id",
          latest_message: { $first: "$$ROOT" },
          unread_count: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$recipient_id", userObjectId] },
                    { $eq: ["$read_at", null] }
                  ]
                },
                1,
                0
              ]
            }
          }
        }
      },
      { $sort: { "latest_message.sent_at": -1, "latest_message._id": -1 } },
      { $limit: limit }
    ]);

    const conversations = await Promise.all(rows.map(async (row) => {
      const participants = await resolveParticipants({
        bookingId: String(row._id),
        userId,
        userRole
      });
      if (!isMessagingAvailable(participants.bookingStatus)) return null;

      const otherUser = await UserModel.findById(participants.recipientUserId)
        .select("first_name last_name profile_image")
        .lean();

      if (!otherUser) {
        throw new AppError("Booking participant not found", 404, "BOOKING_PARTICIPANTS_NOT_FOUND");
      }

      let displayName = `${otherUser.first_name || ""} ${otherUser.last_name || ""}`.trim();
      if (userRole === USER_ROLES.CUSTOMER && participants.providerProfileId) {
        const providerProfile = await ProviderModel.findById(participants.providerProfileId)
          .select("provider_type business_information.business_name")
          .lean();
        const businessName = providerProfile?.business_information?.business_name?.trim();
        if (providerProfile?.provider_type === "Business" && businessName) {
          displayName = businessName;
        }
      }

      return {
        booking_id: String(row._id),
        booking_status: participants.bookingStatus,
        participant: {
          id: participants.recipientUserId,
          display_name: displayName,
          profile_image: otherUser.profile_image || null
        },
        latest_message: toMessageDTO(row.latest_message),
        unread_count: row.unread_count || 0
      };
    }));

    const items = conversations.filter(Boolean);
    return { items, meta: { limit } };
  }

  async function getMessages({ userId, userRole, bookingId }) {
    const participants = await resolveParticipants({ bookingId, userId, userRole });
    assertCanViewConversation(participants.bookingStatus);
    const rows = await CommunicationModel.find({ booking_id: participants.bookingId })
      .sort({ sent_at: 1, _id: 1 })
      .lean();

    return {
      items: rows.map(toMessageDTO),
      meta: { booking_id: participants.bookingId, booking_status: participants.bookingStatus }
    };
  }

  async function sendMessage({ userId, userRole, bookingId, content, replyToId = null }) {
    if (typeof content !== "string" || !content.trim() || content.trim().length > 2000) {
      throw new AppError("Message must contain 1 to 2000 characters", 400, "INVALID_MESSAGE");
    }

    const participants = await resolveParticipants({ bookingId, userId, userRole });
    if (!isMessagingAvailable(participants.bookingStatus)) {
      throw new AppError("Messaging is available for accepted or confirmed bookings", 409, "MESSAGING_NOT_CONFIRMED");
    }

    if (replyToId) {
      const replyTarget = await CommunicationModel.findOne({
        _id: replyToId,
        booking_id: participants.bookingId
      });
      if (!replyTarget) {
        throw new AppError("Reply target not found in this conversation", 404, "MESSAGE_NOT_FOUND");
      }
    }

    const message = await CommunicationModel.create({
      sender_id: participants.senderUserId,
      recipient_id: participants.recipientUserId,
      booking_id: participants.bookingId,
      content: content.trim(),
      reply_to_id: replyToId || null,
      reactions: [],
      communication_status: COMMUNICATION_STATUSES.SENT,
      sent_at: new Date(),
      read_at: null
    });

    return toMessageDTO(message);
  }

  async function markConversationRead({ userId, userRole, bookingId }) {
    const participants = await resolveParticipants({ bookingId, userId, userRole });
    if (!isMessagingAvailable(participants.bookingStatus)) {
      throw new AppError("Read status is available only for accepted or confirmed bookings", 409, "MESSAGING_NOT_CONFIRMED");
    }

    const result = await CommunicationModel.updateMany(
      {
        booking_id: participants.bookingId,
        recipient_id: participants.senderUserId,
        read_at: null
      },
      {
        $set: {
          communication_status: COMMUNICATION_STATUSES.READ,
          read_at: new Date()
        }
      }
    );

    return { modified: result.modifiedCount ?? result.nModified ?? 0 };
  }

  async function setMessageReaction({ userId, userRole, bookingId, messageId, emoji }) {
    const participants = await resolveParticipants({ bookingId, userId, userRole });
    if (!isMessagingAvailable(participants.bookingStatus)) {
      throw new AppError("Messaging is available for accepted or confirmed bookings", 409, "MESSAGING_NOT_CONFIRMED");
    }
    if (emoji !== null && !MESSAGE_REACTIONS.includes(emoji)) {
      throw new AppError("Reaction is not supported", 400, "INVALID_REACTION");
    }

    const message = await CommunicationModel.findOne({
      _id: messageId,
      booking_id: participants.bookingId
    });
    if (!message) {
      throw new AppError("Message not found in this conversation", 404, "MESSAGE_NOT_FOUND");
    }

    if (!Array.isArray(message.reactions)) message.reactions = [];
    const reactionIndex = message.reactions.findIndex(
      (reaction) => String(reaction.user_id) === String(participants.senderUserId)
    );

    if (emoji === null) {
      if (reactionIndex !== -1) message.reactions.splice(reactionIndex, 1);
    } else if (reactionIndex === -1) {
      message.reactions.push({ user_id: participants.senderUserId, emoji });
    } else {
      message.reactions[reactionIndex].emoji = emoji;
    }

    await message.save();
    return toMessageDTO(message);
  }

  return {
    getConversations,
    getMessages,
    sendMessage,
    markConversationRead,
    setMessageReaction
  };
}

let instance;
const getDefaultMessagingService = () => (instance ||= createMessagingService());

module.exports = { createMessagingService, getDefaultMessagingService, toMessageDTO };
