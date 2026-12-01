const { BOOKING_STATUSES: S } = require("./enums");

// PROVISIONAL: This status flow is assumed based on SRS §13 and has not yet been approved by the client.
// If any changes are needed, make them only in this file (do not hard-code them elsewhere).
const BOOKING_TRANSITIONS = {
  [S.REQUESTED]: [S.ACCEPTED, S.REJECTED, S.CANCELLED],
  [S.ACCEPTED]: [S.CONFIRMED, S.CANCELLED],
  [S.CONFIRMED]: [S.IN_PROGRESS, S.CANCELLED],
  [S.IN_PROGRESS]: [S.COMPLETED, S.DISPUTED],
  [S.COMPLETED]: [S.DISPUTED],
  [S.REJECTED]: [],
  [S.CANCELLED]: [],
   // Disputed is handled by Dev14 (a status that follows the decision). Dev7 should not handle anything beyond this point.
  [S.DISPUTED]: [],
};

// Who can change the booking to this status: customer / provider / admin / system (another module)
const TRANSITION_ACTORS = {
  [S.ACCEPTED]: ["provider"],
  [S.REJECTED]: ["provider"],
  [S.CANCELLED]: ["customer", "admin"], // ✱ Confirm whether the provider is also allowed to cancel
  [S.CONFIRMED]: ["system", "admin"], // Triggered by the Payment/Schedule module (Dev10/Dev8)
  [S.IN_PROGRESS]: ["system", "admin"], // Service Completion (Dev12)
  [S.COMPLETED]: ["system", "admin"], // Service Completion (Dev12)
  [S.DISPUTED]: ["system", "admin"], // Disputes (Dev14)
};

// A reason is required
const REASON_REQUIRED = [S.REJECTED, S.CANCELLED];

function canTransition(from, to) {
  return (BOOKING_TRANSITIONS[from] || []).includes(to);
}

function canActorTransition(to, actor) {
  return (TRANSITION_ACTORS[to] || []).includes(actor);
}

function requiresReason(to) {
  return REASON_REQUIRED.includes(to);
}

// Used to display frontend buttons: the next statuses this actor is currently allowed to select
function getAllowedNextStatuses(from, actor) {
  return (BOOKING_TRANSITIONS[from] || []).filter((to) => canActorTransition(to, actor));
}

module.exports = {
  BOOKING_TRANSITIONS,
  TRANSITION_ACTORS,
  REASON_REQUIRED,
  canTransition,
  canActorTransition,
  requiresReason,
  getAllowedNextStatuses,
};