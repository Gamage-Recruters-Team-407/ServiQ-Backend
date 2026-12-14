const test = require("node:test");
const assert = require("node:assert/strict");
const { USER_ROLES } = require("../src/constants/enums");
const { createBookingParticipantResolver } = require("../src/services/messaging/bookingParticipantService");

const ids = {
  booking: "665f00000000000000000001",
  customerProfile: "665f00000000000000000002",
  providerProfile: "665f00000000000000000003",
  customerUser: "665f00000000000000000004",
  providerUser: "665f00000000000000000005",
  unrelatedUser: "665f00000000000000000006"
};

function createModel(record) {
  return {
    findById(id) {
      return {
        select() {
          return this;
        },
        lean: async () => (String(id) === String(record?._id) ? record : null)
      };
    }
  };
}

function createResolver() {
  return createBookingParticipantResolver({
    bookingModel: createModel({
      _id: ids.booking,
      customer_id: ids.customerProfile,
      provider_id: ids.providerProfile,
      booking_status: "Accepted"
    }),
    customerModel: createModel({
      _id: ids.customerProfile,
      user_id: ids.customerUser
    }),
    providerModel: createModel({
      _id: ids.providerProfile,
      user_id: ids.providerUser
    })
  });
}

test("resolves profile IDs to the other booking participant's user ID", async () => {
  const resolveParticipants = createResolver();

  const customerView = await resolveParticipants({
    bookingId: ids.booking,
    userId: ids.customerUser,
    userRole: USER_ROLES.CUSTOMER
  });
  assert.equal(customerView.senderUserId, ids.customerUser);
  assert.equal(customerView.recipientUserId, ids.providerUser);
  assert.equal(customerView.providerProfileId, ids.providerProfile);
  assert.equal(customerView.bookingStatus, "Accepted");

  const providerView = await resolveParticipants({
    bookingId: ids.booking,
    userId: ids.providerUser,
    userRole: USER_ROLES.PROVIDER
  });
  assert.equal(providerView.senderUserId, ids.providerUser);
  assert.equal(providerView.recipientUserId, ids.customerUser);
});

test("does not resolve a booking for a non-participant", async () => {
  await assert.rejects(
    createResolver()({
      bookingId: ids.booking,
      userId: ids.unrelatedUser,
      userRole: USER_ROLES.CUSTOMER
    }),
    (error) => error.statusCode === 404 && error.code === "BOOKING_NOT_FOUND"
  );
});

test("rejects malformed booking IDs and roles outside customer/provider", async () => {
  const resolveParticipants = createResolver();

  await assert.rejects(
    resolveParticipants({
      bookingId: "not-an-object-id",
      userId: ids.customerUser,
      userRole: USER_ROLES.CUSTOMER
    }),
    (error) => error.statusCode === 400 && error.code === "INVALID_BOOKING_ID"
  );

  await assert.rejects(
    resolveParticipants({
      bookingId: ids.booking,
      userId: ids.customerUser,
      userRole: USER_ROLES.ADMIN
    }),
    (error) => error.statusCode === 403 && error.code === "FORBIDDEN"
  );
});
