const { ok, created } = require("../utils/response");
const { getDefaultMessagingService } = require("../services/messaging/messagingService");

const contextFor = (req) => ({
  userId: req.user.id,
  userRole: req.user.role
});

const wrap = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res)).catch(next);

const listConversations = wrap(async (req, res) => {
  const result = await getDefaultMessagingService().getConversations(
    contextFor(req),
    req.valid.query
  );
  ok(res, result.items, result.meta);
});

const getMessages = wrap(async (req, res) => {
  const result = await getDefaultMessagingService().getMessages({
    ...contextFor(req),
    bookingId: req.valid.params.bookingId
  });
  ok(res, result.items, result.meta);
});

const sendMessage = wrap(async (req, res) => {
  const message = await getDefaultMessagingService().sendMessage({
    ...contextFor(req),
    bookingId: req.valid.params.bookingId,
    content: req.valid.body.content,
    replyToId: req.valid.body.reply_to_id
  });
  created(res, message);
});

const setMessageReaction = wrap(async (req, res) => {
  const message = await getDefaultMessagingService().setMessageReaction({
    ...contextFor(req),
    bookingId: req.valid.params.bookingId,
    messageId: req.valid.params.messageId,
    emoji: req.valid.body.emoji
  });
  ok(res, message);
});

const markRead = wrap(async (req, res) => {
  const result = await getDefaultMessagingService().markConversationRead({
    ...contextFor(req),
    bookingId: req.valid.params.bookingId
  });
  ok(res, result);
});

module.exports = { listConversations, getMessages, sendMessage, setMessageReaction, markRead };
