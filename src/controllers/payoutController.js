const Provider = require("../models/Provider");
const payoutService = require("../services/payoutService");

async function resolveProviderId(req) {
  if (req.user?.providerId) return req.user.providerId;
  if (req.user?.provider?._id) return req.user.provider._id;
  if (req.user?.provider) return req.user.provider;

  const userId = req.user?._id || req.user?.id || req.user?.userId;
  if (userId) {
    const provider = await Provider.findOne({ user_id: userId }).lean().catch(() => null);
    if (provider?._id) return provider._id;
  }

  // Fallback for non-production local testing only
  if (process.env.NODE_ENV !== "production") {
    return (
      req.query?.providerId ||
      req.body?.providerId ||
      req.headers["x-provider-id"] ||
      null
    );
  }

  return null;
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
      return res.status(400).json({
        success: false,
        message: err.message || "Failed to submit payout request."
      });
    }
  },

  async getHistory(req, res, next) {
    try {
      const providerId = await resolveProviderId(req);
      const data = await payoutService.getPayoutHistory(providerId, {
        status: req.query.status,
        search: req.query.search,
        sort: req.query.sort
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