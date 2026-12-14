const { z } = require("zod");
const { MESSAGE_REACTIONS } = require("../constants/messageReactions");

const objectId = z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid booking ID");

const bookingIdParam = z.object({ bookingId: objectId });
const messageIdParams = z.object({ bookingId: objectId, messageId: objectId });

const listConversationsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20)
});

const sendMessageBody = z.object({
  content: z.string().trim().min(1).max(2000),
  reply_to_id: objectId.nullable().optional()
}).strict();

const messageReactionBody = z.object({
  emoji: z.enum(MESSAGE_REACTIONS).nullable()
}).strict();

module.exports = {
  bookingIdParam,
  messageIdParams,
  listConversationsQuery,
  sendMessageBody,
  messageReactionBody
};
