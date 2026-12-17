const crypto = require("crypto");
const mongoose = require("mongoose");
const Transaction = require("../models/Transaction");
const Booking = require("../models/Booking");
const BookingStatusHistory = require("../models/BookingStatusHistory");
const { BOOKING_STATUSES } = require("../constants/enums");
const User = require("../models/User");
const { AppError, verifyAccessToken } = require("../utils/authUtils");
const { USER_ROLES, NOTIFICATION_EVENT_TYPES } = require("../constants/enums");
const { getDefaultService } = require("../services/notification.service");
const { sendPaymentConfirmationCodeEmail } = require("../integrations/emailService");

function hashCode(code) {
  return crypto.createHash("sha256").update(String(code).trim()).digest("hex");
}

async function notifyCustomerOfConfirmedTransaction(transaction) {
  try {
    if (!transaction.user_id) return;
    const user = await User.findById(transaction.user_id).select("user_role").lean();
    if (user?.user_role !== USER_ROLES.CUSTOMER) return;

    await getDefaultService().notify({
      recipientId: transaction.user_id,
      eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_STATUS_CHANGE,
      relatedRecordId: String(transaction._id),
      title: "Transaction verified",
      message: "Your transaction confirmation code was verified."
    });
  } catch (error) {
    console.error("[transactions] notification failed:", error.message);
  }
}

function generateSixDigitCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function isValidLuhn(cardNumber) {
  const digits = String(cardNumber || "").replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function detectCardBrand(digits) {
  if (/^4/.test(digits)) return "Visa";
  if (/^(5[1-5]|2[2-7])/.test(digits)) return "Mastercard";
  if (/^3[47]/.test(digits)) return "American Express";
  if (/^6(?:011|5)/.test(digits)) return "Discover";
  return "Card";
}

function isValidExpiry(expiry) {
  const match = /^(\d{2})\/(\d{2})$/.exec(String(expiry || "").trim());
  if (!match) return false;
  const month = Number(match[1]);
  const year = 2000 + Number(match[2]);
  if (month < 1 || month > 12) return false;

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  return year > currentYear || (year === currentYear && month >= currentMonth);
}

function extractOptionalUser(req) {
  try {
    const [scheme, token] = (req.headers.authorization || "").split(" ");
    if (scheme !== "Bearer" || !token || token === "mock_role_switch_token") {
      return null;
    }
    const payload = verifyAccessToken(token);
    return {
      id: payload.sub || payload.id || null,
      email: payload.email ? String(payload.email).toLowerCase().trim() : null
    };
  } catch {
    return null;
  }
}

async function initiateTransaction(req, res, next) {
  try {
    const {
      booking_id,
      booking_reference,
      service_id,
      service_name,
      service_category,
      provider_id,
      provider_name,
      provider_city,
      unit,
      amount,
      currency,
      customer_email,
      cardholder_name,
      card_number,
      card_expiry,
      card_cvv
    } = req.body || {};

    const cleanEmail = String(customer_email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new AppError("Please enter a valid email address.", 400, "INVALID_EMAIL");
    }

    if (!service_id || !service_name || !provider_name) {
      throw new AppError("Service and provider details are required.", 400, "MISSING_BOOKING_INFO");
    }

    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw new AppError("A valid booking amount is required.", 400, "INVALID_AMOUNT");
    }

    const cleanHolder = String(cardholder_name || "").trim();
    if (cleanHolder.length < 2) {
      throw new AppError("Please enter the cardholder name.", 400, "INVALID_CARDHOLDER");
    }

    const cardDigits = String(card_number || "").replace(/\D/g, "");
    if (!isValidLuhn(cardDigits)) {
      throw new AppError("Please enter a valid credit card number.", 400, "INVALID_CARD_NUMBER");
    }

    if (!isValidExpiry(card_expiry)) {
      throw new AppError("Please enter a valid, non-expired card expiry date (MM/YY).", 400, "INVALID_EXPIRY");
    }

    const cvvDigits = String(card_cvv || "").replace(/\D/g, "");
    if (cvvDigits.length < 3 || cvvDigits.length > 4) {
      throw new AppError("Please enter a valid 3 or 4 digit CVV.", 400, "INVALID_CVV");
    }

    const authUser = extractOptionalUser(req);
    const code = generateSixDigitCode();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    let linkedBookingId = null;
    let linkedBookingReference = String(booking_reference || "").trim().toUpperCase();
    if (booking_id && mongoose.Types.ObjectId.isValid(booking_id)) {
      const bookingDoc = await Booking.findById(booking_id).select("_id booking_reference").lean();
      if (bookingDoc) {
        linkedBookingId = bookingDoc._id;
        linkedBookingReference = bookingDoc.booking_reference || linkedBookingReference;
      }
    }

    const transaction = await Transaction.create({
      user_id: authUser?.id || null,
      booking_id: linkedBookingId,
      booking_reference: linkedBookingReference,
      customer_email: cleanEmail,
      service_id: String(service_id),
      service_name: String(service_name),
      service_category: String(service_category || ""),
      provider_id: String(provider_id || ""),
      provider_name: String(provider_name),
      provider_city: String(provider_city || ""),
      unit: String(unit || "service"),
      amount: numericAmount,
      currency: String(currency || "LKR").toUpperCase(),
      card_brand: detectCardBrand(cardDigits),
      card_last4: cardDigits.slice(-4),
      cardholder_name: cleanHolder,
      status: "Pending Verification",
      confirmation_code_hash: hashCode(code),
      confirmation_code_expires_at: expiresAt
    });

    const emailResult = await sendPaymentConfirmationCodeEmail({
      to: cleanEmail,
      customerName: cleanHolder,
      serviceName: transaction.service_name,
      providerName: transaction.provider_name,
      amount: transaction.amount,
      currency: transaction.currency,
      code,
      transactionRef: transaction.transaction_reference
    });

    return res.status(201).json({
      success: true,
      message: "Confirmation code sent to your email.",
      data: {
        transaction_id: transaction._id,
        transaction_reference: transaction.transaction_reference,
        booking_id: transaction.booking_id,
        booking_reference: transaction.booking_reference,
        customer_email: transaction.customer_email,
        service_id: transaction.service_id,
        service_name: transaction.service_name,
        service_category: transaction.service_category,
        provider_name: transaction.provider_name,
        provider_city: transaction.provider_city,
        unit: transaction.unit,
        amount: transaction.amount,
        currency: transaction.currency,
        card_brand: transaction.card_brand,
        card_last4: transaction.card_last4,
        status: transaction.status,
        email_delivered: Boolean(emailResult?.delivered),
        dev_hint:
          !emailResult?.delivered && process.env.NODE_ENV !== "production"
            ? "SMTP is not configured yet; check backend console for the confirmation code."
            : undefined
      }
    });
  } catch (err) {
    return next(err);
  }
}

async function confirmTransaction(req, res, next) {
  try {
    const { transaction_id, transaction_reference, code } = req.body || {};
    const cleanCode = String(code || "").trim();

    if (!/^\d{6}$/.test(cleanCode)) {
      throw new AppError("Please enter the 6-digit confirmation code.", 400, "INVALID_CODE_FORMAT");
    }

    const query = transaction_id
      ? { _id: transaction_id }
      : transaction_reference
      ? { transaction_reference: String(transaction_reference).toUpperCase().trim() }
      : null;

    if (!query) {
      throw new AppError("Transaction identifier is required.", 400, "MISSING_TRANSACTION_ID");
    }

    const transaction = await Transaction.findOne(query).select("+confirmation_code_hash");
    if (!transaction) {
      throw new AppError("Transaction not found.", 404, "TRANSACTION_NOT_FOUND");
    }

    if (transaction.status === "Confirmed") {
      return res.status(200).json({
        success: true,
        message: "Transaction already confirmed.",
        data: {
          transaction_id: transaction._id,
          transaction_reference: transaction.transaction_reference,
          booking_id: transaction.booking_id,
          booking_reference: transaction.booking_reference,
          status: transaction.status,
          confirmed_at: transaction.confirmed_at
        }
      });
    }

    if (
      !transaction.confirmation_code_expires_at ||
      transaction.confirmation_code_expires_at.getTime() < Date.now()
    ) {
      throw new AppError("Confirmation code has expired. Please request a new code.", 400, "CODE_EXPIRED");
    }

    if (transaction.confirmation_code_hash !== hashCode(cleanCode)) {
      throw new AppError("Invalid confirmation code. Please check your email and try again.", 400, "INVALID_CODE");
    }

    const confirmedAt = new Date();
    const confirmedTransaction = await Transaction.findOneAndUpdate(
      {
        _id: transaction._id,
        status: "Pending Verification",
        confirmation_code_hash: transaction.confirmation_code_hash
      },
      {
        $set: {
          status: "Confirmed",
          confirmed_at: confirmedAt,
          confirmation_code_hash: null
        }
      },
      { new: true, runValidators: true }
    );

    if (!confirmedTransaction) {
      const current = await Transaction.findOne(query).select(
  "status transaction_reference booking_id booking_reference confirmed_at"
);
      if (!current) {
        throw new AppError("Transaction not found.", 404, "TRANSACTION_NOT_FOUND");
      }
      if (current.status === "Confirmed") {
        return res.status(200).json({
          success: true,
          message: "Transaction already confirmed.",
          data: {
  transaction_id: current._id,
  transaction_reference: current.transaction_reference,
  booking_id: current.booking_id,
  booking_reference: current.booking_reference,
  status: current.status,
  confirmed_at: current.confirmed_at
}
        });
      }
      throw new AppError(
        "Transaction status changed. Please retry confirmation.",
        409,
        "TRANSACTION_CONFIRMATION_CONFLICT"
      );
    }

    await notifyCustomerOfConfirmedTransaction(confirmedTransaction);

    if (transaction.booking_id) {
      const bookingDoc = await Booking.findById(transaction.booking_id);
      if (
        bookingDoc &&
        [BOOKING_STATUSES.ACCEPTED, BOOKING_STATUSES.REQUESTED].includes(bookingDoc.booking_status)
      ) {
        const previousStatus = bookingDoc.booking_status;
        bookingDoc.booking_status = BOOKING_STATUSES.CONFIRMED;
        await bookingDoc.save();
        await BookingStatusHistory.create({
          booking_id: bookingDoc._id,
          from_status: previousStatus,
          to_status: BOOKING_STATUSES.CONFIRMED,
          changed_by: transaction.user_id || null,
          changed_by_role: "system",
          reason: `Payment confirmed (${transaction.transaction_reference})`
        });
      }
    }

    return res.status(200).json({
      success: true,
      message: "Transaction confirmed successfully.",
      data: {
        transaction_id: confirmedTransaction._id,
        transaction_reference: confirmedTransaction.transaction_reference,
        booking_id: confirmedTransaction.booking_id,
        booking_reference: confirmedTransaction.booking_reference,
        customer_email: confirmedTransaction.customer_email,
        service_name: confirmedTransaction.service_name,
        provider_name: confirmedTransaction.provider_name,
        amount: confirmedTransaction.amount,
        currency: confirmedTransaction.currency,
        card_brand: confirmedTransaction.card_brand,
        card_last4: confirmedTransaction.card_last4,
        status: confirmedTransaction.status,
        confirmed_at: confirmedTransaction.confirmed_at
      }
    });
  } catch (err) {
    return next(err);
  }
}

async function resendConfirmationCode(req, res, next) {
  try {
    const { transaction_id, transaction_reference } = req.body || {};
    const query = transaction_id
      ? { _id: transaction_id }
      : transaction_reference
      ? { transaction_reference: String(transaction_reference).toUpperCase().trim() }
      : null;

    if (!query) {
      throw new AppError("Transaction identifier is required.", 400, "MISSING_TRANSACTION_ID");
    }

    const transaction = await Transaction.findOne(query);
    if (!transaction) {
      throw new AppError("Transaction not found.", 404, "TRANSACTION_NOT_FOUND");
    }

    if (transaction.status === "Confirmed") {
      throw new AppError("This transaction is already confirmed.", 400, "ALREADY_CONFIRMED");
    }

    const code = generateSixDigitCode();
    transaction.confirmation_code_hash = hashCode(code);
    transaction.confirmation_code_expires_at = new Date(Date.now() + 10 * 60 * 1000);
    await transaction.save();

    const emailResult = await sendPaymentConfirmationCodeEmail({
      to: transaction.customer_email,
      customerName: transaction.cardholder_name,
      serviceName: transaction.service_name,
      providerName: transaction.provider_name,
      amount: transaction.amount,
      currency: transaction.currency,
      code,
      transactionRef: transaction.transaction_reference
    });

    return res.status(200).json({
      success: true,
      message: "A new confirmation code has been sent to your email.",
      data: {
        transaction_id: transaction._id,
        transaction_reference: transaction.transaction_reference,
        email_delivered: Boolean(emailResult?.delivered)
      }
    });
  } catch (err) {
    return next(err);
  }
}

async function getTransactions(req, res, next) {
  try {
    const authUser = extractOptionalUser(req);
    const queryEmail = req.query.email ? String(req.query.email).toLowerCase().trim() : null;

    const orFilters = [];
    if (authUser?.id) {
      orFilters.push({ user_id: authUser.id });
    }
    if (authUser?.email) {
      orFilters.push({ customer_email: authUser.email });
    }
    if (queryEmail) {
      orFilters.push({ customer_email: queryEmail });
    }

    if (orFilters.length === 0) {
      return res.status(200).json({
        success: true,
        data: []
      });
    }

    const transactions = await Transaction.find({ $or: orFilters })
      .sort({ created_at: -1 })
      .limit(100)
      .lean();

    return res.status(200).json({
      success: true,
      data: transactions
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  initiateTransaction,
  confirmTransaction,
  resendConfirmationCode,
  getTransactions
};
