const test = require("node:test");
const assert = require("node:assert/strict");
const { COMMUNICATION_STATUSES, USER_ROLES } = require("../src/constants/enums");
const { createMessagingService } = require("../src/services/messaging/messagingService");
const {
  messageReactionBody,
  sendMessageBody
} = require("../src/validations/messaging.validation");

const bookingId = "665f00000000000000000001";
const customerUserId = "665f00000000000000000004";
const providerUserId = "665f00000000000000000005";

function createResolver(bookingStatus = "Confirmed") {
  return async ({ bookingId: requestedBookingId, userId, userRole }) => {
    assert.equal(requestedBookingId, bookingId);
    const isCustomer = userRole === USER_ROLES.CUSTOMER && userId === customerUserId;
    const isProvider = userRole === USER_ROLES.PROVIDER && userId === providerUserId;
    if (!isCustomer && !isProvider) {
      const error = new Error("Booking not found");
      error.statusCode = 404;
      throw error;
    }
    return {
      bookingId,
      customerProfileId: "665f00000000000000000002",
      providerProfileId: "665f00000000000000000003",
      bookingStatus,
      senderUserId: userId,
      recipientUserId: isCustomer ? providerUserId : customerUserId
    };
  };
}

function queryResult(value) {
  return {
    select() {
      return this;
    },
    sort() {
      return this;
    },
    lean: async () => value
  };
}

test("sends a trimmed message to the participant resolved from the booking", async () => {
  let savedMessage;
  const service = createMessagingService({
    resolveBookingParticipants: createResolver("Accepted"),
    Communication: {
      create: async (data) => {
        savedMessage = { _id: "message-1", ...data };
        return savedMessage;
      }
    }
  });

  const result = await service.sendMessage({
    userId: customerUserId,
    userRole: USER_ROLES.CUSTOMER,
    bookingId,
    content: "  See you tomorrow  "
  });

  assert.equal(savedMessage.sender_id, customerUserId);
  assert.equal(savedMessage.recipient_id, providerUserId);
  assert.equal(savedMessage.booking_id, bookingId);
  assert.equal(savedMessage.content, "See you tomorrow");
  assert.equal(result.communication_status, COMMUNICATION_STATUSES.SENT);
});

test("sends a reply only when the referenced message belongs to the same booking", async () => {
  const replyToId = "665f00000000000000000007";
  let created;
  const service = createMessagingService({
    resolveBookingParticipants: createResolver(),
    Communication: {
      findOne: async (filter) => {
        assert.deepEqual(filter, { _id: replyToId, booking_id: bookingId });
        return { _id: replyToId };
      },
      create: async (data) => {
        created = { _id: "message-2", ...data };
        return created;
      }
    }
  });

  const result = await service.sendMessage({
    userId: customerUserId,
    userRole: USER_ROLES.CUSTOMER,
    bookingId,
    content: "That works for me.",
    replyToId
  });

  assert.equal(created.reply_to_id, replyToId);
  assert.equal(result.reply_to_id, replyToId);
  assert.deepEqual(result.reactions, []);
});

test("rejects replies to messages outside the booking conversation", async () => {
  const service = createMessagingService({
    resolveBookingParticipants: createResolver(),
    Communication: {
      findOne: async () => null,
      create: async () => assert.fail("must not save")
    }
  });

  await assert.rejects(
    service.sendMessage({
      userId: customerUserId,
      userRole: USER_ROLES.CUSTOMER,
      bookingId,
      content: "Unrelated reply",
      replyToId: "665f00000000000000000007"
    }),
    (error) => error.code === "MESSAGE_NOT_FOUND" && error.statusCode === 404
  );
});

test("rejects messages for ended bookings", async () => {
  const service = createMessagingService({
    resolveBookingParticipants: createResolver("Completed"),
    Communication: { create: async () => assert.fail("must not save") }
  });

  await assert.rejects(
    service.sendMessage({
      userId: customerUserId,
      userRole: USER_ROLES.CUSTOMER,
      bookingId,
      content: "A follow-up"
    }),
    (error) => error.code === "MESSAGING_NOT_CONFIRMED" && error.statusCode === 409
  );
});

test("rejects sending and reacting before a booking is accepted", async () => {
  for (const bookingStatus of ["Requested", "In Progress"]) {
    let databaseTouched = false;
    const service = createMessagingService({
      resolveBookingParticipants: createResolver(bookingStatus),
      Communication: {
        create: async () => {
          databaseTouched = true;
        },
        findOne: async () => {
          databaseTouched = true;
        }
      }
    });
    const request = {
      userId: customerUserId,
      userRole: USER_ROLES.CUSTOMER,
      bookingId
    };

    await assert.rejects(
      service.sendMessage({ ...request, content: "Not yet" }),
      (error) => error.code === "MESSAGING_NOT_CONFIRMED" && error.statusCode === 409
    );
    await assert.rejects(
      service.setMessageReaction({
        ...request,
        messageId: "665f00000000000000000008",
        emoji: "👍"
      }),
      (error) => error.code === "MESSAGING_NOT_CONFIRMED" && error.statusCode === 409
    );
    assert.equal(databaseTouched, false);
  }
});

test("returns only messages attached to the resolved booking in chronological order", async () => {
  const messages = [
    { _id: "message-1", booking_id: bookingId, sender_id: customerUserId, recipient_id: providerUserId, content: "First", communication_status: "Sent" },
    { _id: "message-2", booking_id: bookingId, sender_id: providerUserId, recipient_id: customerUserId, content: "Reply", communication_status: "Sent" }
  ];
  let query;
  const service = createMessagingService({
    resolveBookingParticipants: createResolver("Accepted"),
    Communication: {
      find: (filter) => {
        query = filter;
        return queryResult(messages);
      }
    }
  });

  const result = await service.getMessages({
    userId: customerUserId,
    userRole: USER_ROLES.CUSTOMER,
    bookingId
  });

  assert.deepEqual(query, { booking_id: bookingId });
  assert.deepEqual(result.items.map((item) => item.content), ["First", "Reply"]);
  assert.equal(result.meta.booking_status, "Accepted");
});

test("denies history access before acceptance and after the active booking statuses", async () => {
  for (const bookingStatus of [
    "Requested",
    "In Progress",
    "Completed",
    "Cancelled",
    "Rejected",
    "Disputed"
  ]) {
    let historyQueried = false;
    const service = createMessagingService({
      resolveBookingParticipants: createResolver(bookingStatus),
      Communication: {
        find: () => {
          historyQueried = true;
          return queryResult([]);
        }
      }
    });

    await assert.rejects(
      service.getMessages({
        userId: customerUserId,
        userRole: USER_ROLES.CUSTOMER,
        bookingId
      }),
      (error) => error.code === "MESSAGING_NOT_CONFIRMED" && error.statusCode === 409
    );
    assert.equal(historyQueried, false);
  }
});

test("includes accepted and confirmed bookings in the conversation list", async () => {
  const acceptedBookingId = "665f00000000000000000009";
  const requestedBookingId = "665f00000000000000000010";
  const service = createMessagingService({
    resolveBookingParticipants: async ({ bookingId: requestedBookingId }) => ({
      bookingId: requestedBookingId,
      bookingStatus: requestedBookingId === bookingId
        ? "Confirmed"
        : requestedBookingId === acceptedBookingId
          ? "Accepted"
          : "Requested",
      senderUserId: customerUserId,
      recipientUserId: providerUserId
    }),
    Communication: {
      aggregate: async () => [bookingId, acceptedBookingId, requestedBookingId].map((id) => ({
        _id: id,
        unread_count: 0,
        latest_message: {
          _id: `message-${id}`,
          booking_id: id,
          sender_id: customerUserId,
          recipient_id: providerUserId,
          content: "Saved",
          communication_status: "Sent",
          sent_at: new Date()
        }
      }))
    },
    User: {
      findById: () => queryResult({
        _id: providerUserId,
        first_name: "Provider",
        last_name: "Name"
      })
    }
  });

  const result = await service.getConversations(
    { userId: customerUserId, userRole: USER_ROLES.CUSTOMER },
    { limit: 20 }
  );

  assert.deepEqual(result.items.map((item) => item.booking_id), [bookingId, acceptedBookingId]);
});

test("denies non-participants access to history, sending, and read receipts", async () => {
  let databaseTouched = false;
  const service = createMessagingService({
    resolveBookingParticipants: createResolver(),
    Communication: {
      find: () => {
        databaseTouched = true;
        return queryResult([]);
      },
      create: async () => {
        databaseTouched = true;
      },
      updateMany: async () => {
        databaseTouched = true;
      },
      findOne: async () => {
        databaseTouched = true;
      }
    }
  });
  const request = {
    userId: "665f00000000000000000006",
    userRole: USER_ROLES.CUSTOMER,
    bookingId
  };

  await assert.rejects(service.getMessages(request), (error) => error.statusCode === 404);
  await assert.rejects(
    service.sendMessage({ ...request, content: "Not authorized" }),
    (error) => error.statusCode === 404
  );
  await assert.rejects(service.markConversationRead(request), (error) => error.statusCode === 404);
  await assert.rejects(
    service.setMessageReaction({ ...request, messageId: "message-1", emoji: "👍" }),
    (error) => error.statusCode === 404
  );
  assert.equal(databaseTouched, false);
});

test("does not expose a conversation to a non-booking participant", async () => {
  let participantLookup = false;
  const service = createMessagingService({
    resolveBookingParticipants: createResolver(),
    Communication: {
      aggregate: async () => [{
        _id: bookingId,
        unread_count: 0,
        latest_message: {
          _id: "message-1",
          booking_id: bookingId,
          sender_id: customerUserId,
          recipient_id: providerUserId,
          content: "Private",
          communication_status: "Sent",
          sent_at: new Date()
        }
      }]
    },
    User: {
      findById: () => {
        participantLookup = true;
        return queryResult(null);
      }
    }
  });

  await assert.rejects(
    service.getConversations({
      userId: "665f00000000000000000006",
      userRole: USER_ROLES.CUSTOMER
    }),
    (error) => error.statusCode === 404
  );
  assert.equal(participantLookup, false);
});

test("marks only incoming unread messages as read", async () => {
  let update;
  const service = createMessagingService({
    resolveBookingParticipants: createResolver("Accepted"),
    Communication: {
      updateMany: async (filter, patch) => {
        update = { filter, patch };
        return { modifiedCount: 2 };
      }
    }
  });

  const result = await service.markConversationRead({
    userId: customerUserId,
    userRole: USER_ROLES.CUSTOMER,
    bookingId
  });

  assert.deepEqual(update.filter, {
    booking_id: bookingId,
    recipient_id: customerUserId,
    read_at: null
  });
  assert.equal(update.patch.$set.communication_status, COMMUNICATION_STATUSES.READ);
  assert.equal(result.modified, 2);
});

test("rejects client-supplied sender or recipient fields", () => {
  assert.deepEqual(sendMessageBody.parse({ content: "Hello" }), { content: "Hello" });
  assert.deepEqual(
    sendMessageBody.parse({ content: "Reply", reply_to_id: "665f00000000000000000007" }),
    { content: "Reply", reply_to_id: "665f00000000000000000007" }
  );
  assert.throws(() =>
    sendMessageBody.parse({
      content: "Hello",
      sender_id: providerUserId,
      recipient_id: customerUserId
    })
  );
});

test("allows a participant to replace and remove their reaction", async () => {
  const message = {
    _id: "665f00000000000000000008",
    booking_id: bookingId,
    sender_id: providerUserId,
    recipient_id: customerUserId,
    content: "Confirmed",
    reactions: [],
    save: async () => {}
  };
  const service = createMessagingService({
    resolveBookingParticipants: createResolver("Accepted"),
    Communication: {
      findOne: async (filter) => {
        assert.deepEqual(filter, { _id: message._id, booking_id: bookingId });
        return message;
      }
    }
  });
  const request = {
    userId: customerUserId,
    userRole: USER_ROLES.CUSTOMER,
    bookingId,
    messageId: message._id
  };

  const first = await service.setMessageReaction({ ...request, emoji: "👍" });
  assert.deepEqual(first.reactions, [{ user_id: customerUserId, emoji: "👍" }]);

  const replaced = await service.setMessageReaction({ ...request, emoji: "🙏" });
  assert.deepEqual(replaced.reactions, [{ user_id: customerUserId, emoji: "🙏" }]);

  const removed = await service.setMessageReaction({ ...request, emoji: null });
  assert.deepEqual(removed.reactions, []);
});

test("rejects reactions for ended bookings and unsupported emoji", async () => {
  let databaseTouched = false;
  const endedService = createMessagingService({
    resolveBookingParticipants: createResolver("Completed"),
    Communication: {
      findOne: async () => {
        databaseTouched = true;
      }
    }
  });
  await assert.rejects(
    endedService.setMessageReaction({
      userId: customerUserId,
      userRole: USER_ROLES.CUSTOMER,
      bookingId,
      messageId: "message-1",
      emoji: "👍"
    }),
    (error) => error.code === "MESSAGING_NOT_CONFIRMED" && error.statusCode === 409
  );
  assert.equal(databaseTouched, false);

  const activeService = createMessagingService({
    resolveBookingParticipants: createResolver(),
    Communication: { findOne: async () => assert.fail("must not look up message") }
  });
  await assert.rejects(
    activeService.setMessageReaction({
      userId: customerUserId,
      userRole: USER_ROLES.CUSTOMER,
      bookingId,
      messageId: "message-1",
      emoji: "🔥"
    }),
    (error) => error.code === "INVALID_REACTION" && error.statusCode === 400
  );
});

test("accepts only the five supported message reactions", () => {
  assert.equal(messageReactionBody.parse({ emoji: "👍" }).emoji, "👍");
  assert.equal(messageReactionBody.parse({ emoji: null }).emoji, null);
  assert.throws(() => messageReactionBody.parse({ emoji: "🔥" }));
});

test("lists conversations with unread counts and the other booking participant", async () => {
  const sentAt = new Date("2026-12-10T00:00:00.000Z");
  const pipeline = [];
  const service = createMessagingService({
    resolveBookingParticipants: createResolver(),
    Communication: {
      aggregate: async (steps) => {
        pipeline.push(...steps);
        return [{
          _id: bookingId,
          unread_count: 3,
          latest_message: {
            _id: "message-3",
            booking_id: bookingId,
            sender_id: providerUserId,
            recipient_id: customerUserId,
            content: "Hello",
            communication_status: "Sent",
            sent_at: sentAt
          }
        }];
      }
    },
    User: {
      findById: () => queryResult({
        _id: providerUserId,
        first_name: "Mala",
        last_name: "Perera",
        profile_image: null
      })
    },
    Provider: {
      findById: (id) => {
        assert.equal(id, "665f00000000000000000003");
        return queryResult({
          provider_type: "Business",
          business_information: { business_name: "Lakshan Car Center" }
        });
      }
    }
  });

  const result = await service.getConversations(
    { userId: customerUserId, userRole: USER_ROLES.CUSTOMER },
    { limit: 10 }
  );

  const participantMatch = pipeline[0].$match.$or;
  assert.deepEqual(
    participantMatch.map((entry) => String(entry.sender_id || entry.recipient_id)),
    [customerUserId, customerUserId]
  );
  assert.equal(pipeline[pipeline.length - 1].$limit, 10);
  assert.equal(result.items[0].participant.display_name, "Lakshan Car Center");
  assert.equal(result.items[0].unread_count, 3);
  assert.equal(result.items[0].latest_message.content, "Hello");
});
