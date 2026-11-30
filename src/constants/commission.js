const { COMMISSION_STATUSES: S } = require("./enums");

// Allowed commission status transitions (SRS 17.8).
// ASSUMPTION: final status rules still need client confirmation (SRS 17.8 / 17.19).
const COMMISSION_STATUS_TRANSITIONS = {
  [S.PENDING]: [S.CALCULATED, S.CANCELLED],
  [S.CALCULATED]: [S.CONFIRMED, S.CANCELLED],
  [S.CONFIRMED]: [S.APPLIED, S.ADJUSTED, S.REVERSED],
  [S.APPLIED]: [S.ADJUSTED, S.REVERSED],
  [S.ADJUSTED]: [S.APPLIED, S.REVERSED],
  [S.REVERSED]: [],
  [S.CANCELLED]: []
};

// Statuses in which an administrator may still adjust the amount.
const ADJUSTABLE_STATUSES = [S.CONFIRMED, S.APPLIED, S.ADJUSTED];

// Statuses that are final: the commission record must not be changed any more.
const FINAL_STATUSES = [S.REVERSED, S.CANCELLED];

// Commission models the schema can express today (one rate_or_fixed_amount value).
// Tiered / Hybrid need extra rule fields once the client confirms the model.
const SUPPORTED_COMMISSION_TYPES = ["Percentage", "Fixed"];

module.exports = {
  COMMISSION_STATUS_TRANSITIONS,
  ADJUSTABLE_STATUSES,
  FINAL_STATUSES,
  SUPPORTED_COMMISSION_TYPES
};
