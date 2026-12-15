const express = require("express");
const { authenticate, authorize } = require("../middlewares/auth");
const validate = require("../middlewares/validate");
const { USER_ROLES } = require("../constants/enums");
const v = require("../validations/messaging.validation");
const c = require("../controllers/messages.controller");

const router = express.Router();

router.use(authenticate, authorize(USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER));

router.get("/", validate({ query: v.listConversationsQuery }), c.listConversations);
router.get("/:bookingId", validate({ params: v.bookingIdParam }), c.getMessages);
router.post(
  "/:bookingId",
  validate({ params: v.bookingIdParam, body: v.sendMessageBody }),
  c.sendMessage
);
router.patch(
  "/:bookingId/:messageId/reaction",
  validate({ params: v.messageIdParams, body: v.messageReactionBody }),
  c.setMessageReaction
);
router.patch("/:bookingId/read", validate({ params: v.bookingIdParam }), c.markRead);

module.exports = router;
