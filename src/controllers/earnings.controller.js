const { getDefaultEarningsService } = require("../services/earnings.service");
const { ok, created } = require("../utils/response");

function createEarningsController(service = getDefaultEarningsService()) {
  return {
    calculate: async (req, res, next) => {
      try {
        const result = await service.calculateEarningsForPayment(
          req.valid.body.payment_id,
          req.user
        );
        if (result.already_exists) {
          return ok(res, result.earnings, { already_exists: true });
        }
        return created(res, result.earnings);
      } catch (err) {
        return next(err);
      }
    },

    getProviderSummary: async (req, res, next) => {
      try {
        const providerIdParam = req.valid?.params?.providerId || "me";
        const data = await service.getProviderEarningsSummary(
          providerIdParam,
          req.user,
          req.valid?.query || {}
        );
        return ok(res, data);
      } catch (err) {
        return next(err);
      }
    },

    listProviderEarnings: async (req, res, next) => {
      try {
        const providerIdParam = req.valid?.params?.providerId || "me";
        const { items, meta, totals } = await service.listProviderEarnings(
          providerIdParam,
          req.user,
          req.valid?.query || {}
        );
        return ok(res, items, { ...meta, totals });
      } catch (err) {
        return next(err);
      }
    },

    getProviderEarningDetail: async (req, res, next) => {
      try {
        const providerIdParam = req.valid?.params?.providerId || "me";
        const earningId = req.valid.params.earningId;
        const data = await service.getProviderEarningDetail(
          providerIdParam,
          earningId,
          req.user
        );
        return ok(res, data);
      } catch (err) {
        return next(err);
      }
    },

    exportProviderEarningsCsv: async (req, res, next) => {
      try {
        const providerIdParam = req.valid?.params?.providerId || "me";
        const csv = await service.exportProviderEarningsCsv(
          providerIdParam,
          req.user,
          req.valid?.query || {}
        );
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="serviq-earnings-history.csv"');
        return res.status(200).send(csv);
      } catch (err) {
        return next(err);
      }
    },

    listAllAdmin: async (req, res, next) => {
      try {
        const { items, meta } = await service.listAllEarningsAdmin(req.valid?.query || {});
        return ok(res, items, meta);
      } catch (err) {
        return next(err);
      }
    },

    getByIdAdmin: async (req, res, next) => {
      try {
        const data = await service.getEarningByIdAdmin(req.valid.params.id);
        return ok(res, data);
      } catch (err) {
        return next(err);
      }
    },

    updateStatusAdmin: async (req, res, next) => {
      try {
        const data = await service.updateEarningsStatusAdmin(
          req.valid.params.id,
          req.valid.body,
          req.user,
          req
        );
        return ok(res, data);
      } catch (err) {
        return next(err);
      }
    },

    adjustAdmin: async (req, res, next) => {
      try {
        const data = await service.adjustEarningsAdmin(
          req.valid.params.id,
          req.valid.body,
          req.user,
          req
        );
        return ok(res, data);
      } catch (err) {
        return next(err);
      }
    }
  };
}

const earningsController = createEarningsController();

module.exports = {
  createEarningsController,
  earningsController
};
