const { BOOKING_STATUSES } = require("../constants/enums");

const NEXT_BOOKING_STATUSES = {
  [BOOKING_STATUSES.CONFIRMED]: [BOOKING_STATUSES.IN_PROGRESS],
  [BOOKING_STATUSES.IN_PROGRESS]: [BOOKING_STATUSES.COMPLETED]
};

function isAllowedProgressTransition(currentStatus, nextStatus) {
  return (NEXT_BOOKING_STATUSES[currentStatus] || []).includes(nextStatus);
}

module.exports = { isAllowedProgressTransition };
