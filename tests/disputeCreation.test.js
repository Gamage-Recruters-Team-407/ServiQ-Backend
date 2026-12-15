const { it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const Booking = require("../src/models/Booking");
const Customer = require("../src/models/Customer");
const Dispute = require("../src/models/Dispute");
const Payment = require("../src/models/Payment");
const Provider = require("../src/models/Provider");
const disputeController = require("../src/controllers/disputeController");
const { DISPUTE_CATEGORIES, USER_ROLES } = require("../src/constants/enums");

it("allows both booking participants to raise separate disputes for one booking", async () => {
  const originalMethods = {
    bookingFindById: Booking.findById,
    customerFindOne: Customer.findOne,
    disputeCreate: Dispute.create,
    paymentFindOne: Payment.findOne,
    providerFindOne: Provider.findOne,
  };
  const bookingId = new mongoose.Types.ObjectId();
  const customerId = new mongoose.Types.ObjectId();
  const providerId = new mongoose.Types.ObjectId();
  const createdDisputes = [];

  Booking.findById = async () => ({
    _id: bookingId,
    customer_id: customerId,
    provider_id: providerId,
    service_id: new mongoose.Types.ObjectId(),
  });
  Customer.findOne = async () => ({ _id: customerId });
  Provider.findOne = async () => ({ _id: providerId });
  Payment.findOne = () => ({ sort: async () => null });
  Dispute.create = async (data) => {
    createdDisputes.push(data);
    return data;
  };

  const raiseAs = async (userRole) => {
    const response = {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    };

    await disputeController.createDispute(
      {
        body: {
          booking_id: bookingId.toString(),
          category: DISPUTE_CATEGORIES.OTHER,
          title: `${userRole} concern`,
          description: "A separate issue related to this booking.",
        },
        user: { _id: new mongoose.Types.ObjectId(), user_role: userRole },
      },
      response,
      (error) => {
        throw error;
      }
    );

    assert.equal(response.statusCode, 201);
  };

  try {
    await raiseAs(USER_ROLES.CUSTOMER);
    await raiseAs(USER_ROLES.PROVIDER);

    assert.equal(createdDisputes.length, 2);
    assert.deepEqual(
      createdDisputes.map((dispute) => dispute.raised_by_role),
      [USER_ROLES.CUSTOMER, USER_ROLES.PROVIDER]
    );
    assert.ok(createdDisputes.every((dispute) => dispute.booking_id.equals(bookingId)));
  } finally {
    Booking.findById = originalMethods.bookingFindById;
    Customer.findOne = originalMethods.customerFindOne;
    Dispute.create = originalMethods.disputeCreate;
    Payment.findOne = originalMethods.paymentFindOne;
    Provider.findOne = originalMethods.providerFindOne;
  }
});

it("filters participant disputes by who raised them", async () => {
  const originalMethods = {
    customerFindOne: Customer.findOne,
    disputeCountDocuments: Dispute.countDocuments,
    disputeFind: Dispute.find,
  };
  const userId = new mongoose.Types.ObjectId();
  let appliedFilter;
  const query = {
    populate() {
      return this;
    },
    sort() {
      return this;
    },
    skip() {
      return this;
    },
    limit() {
      return this;
    },
    lean: async () => [],
  };
  const response = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };

  Customer.findOne = async () => ({ _id: new mongoose.Types.ObjectId() });
  Dispute.find = (filter) => {
    appliedFilter = filter;
    return query;
  };
  Dispute.countDocuments = async (filter) => {
    assert.equal(filter, appliedFilter);
    return 0;
  };

  const listForDirection = async (direction) => {
    await disputeController.getMyDisputes(
      {
        user: { _id: userId, user_role: USER_ROLES.CUSTOMER },
        query: { direction },
      },
      response,
      (error) => {
        throw error;
      }
    );
    assert.equal(response.statusCode, 200);
  };

  try {
    await listForDirection("raised_by_me");
    assert.ok(appliedFilter.raised_by.equals(userId));

    await listForDirection("raised_against_me");
    assert.ok(appliedFilter.raised_by.$ne.equals(userId));
  } finally {
    Customer.findOne = originalMethods.customerFindOne;
    Dispute.countDocuments = originalMethods.disputeCountDocuments;
    Dispute.find = originalMethods.disputeFind;
  }
});
