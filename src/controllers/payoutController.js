const Provider = require("../models/Provider");
const payoutService = require("../services/payoutService");
const AppError = require("../utils/AppError");

async function resolveProviderId(req) {
  const userId = req.user?._id;
  const provider = userId ? await Provider.findOne({ user_id: userId }, "_id").lean() : null;
  if (!provider) throw new AppError("Provider profile is required.", 403, "PAYOUT_PROVIDER_REQUIRED");
  return provider._id;
}

const payoutController = {
  async getDashboard(req, res, next) {
    try {
      const providerId = await resolveProviderId(req);
      const months = Number(req.query.months) || 6;
      const data = await payoutService.getDashboard(providerId, months);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      return next(err);
    }
  },

  async getEligibility(req, res, next) {
    try {
      const providerId = await resolveProviderId(req);
      const data = await payoutService.getEligibility(providerId);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      return next(err);
    }
  },

  async requestPayout(req, res, next) {
    try {
      const providerId = await resolveProviderId(req);
      const created = await payoutService.requestPayout(providerId, req.body || {});
      return res.status(201).json({
        success: true,
        message: "Payout request submitted successfully.",
        data: created
      });
    } catch (err) {
      return next(err);
    }
  },

  async getHistory(req, res, next) {
    try {
      const providerId = await resolveProviderId(req);
      const data = await payoutService.getPayoutHistory(providerId, {
        status: req.query.status,
        search: req.query.search,
        sort: req.query.sort,
        dateRange: req.query.dateRange
      });
      return res.status(200).json({ success: true, data });
    } catch (err) {
      return next(err);
    }
  },

  async getDetails(req, res, next) {
    try {
      const providerId = await resolveProviderId(req);
      const { payoutId } = req.params;
      const data = await payoutService.getPayoutById(payoutId, providerId);
      if (!data) {
        return res.status(404).json({ success: false, message: "Payout record not found." });
      }
      return res.status(200).json({ success: true, data });
    } catch (err) {
      return next(err);
    }
  }
};

module.exports = { payoutController };
