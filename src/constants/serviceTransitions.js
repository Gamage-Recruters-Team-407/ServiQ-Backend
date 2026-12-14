const { SERVICE_STATUSES, CATEGORY_STATUSES, USER_ROLES } = require("./enums");

const SERVICE_STATUS_TRANSITIONS = Object.freeze({
  [SERVICE_STATUSES.ACTIVE]: [
    SERVICE_STATUSES.INACTIVE,
    SERVICE_STATUSES.TEMPORARILY_UNAVAILABLE,
    SERVICE_STATUSES.ARCHIVED
  ],
  [SERVICE_STATUSES.INACTIVE]: [
    SERVICE_STATUSES.ACTIVE,
    SERVICE_STATUSES.TEMPORARILY_UNAVAILABLE,
    SERVICE_STATUSES.ARCHIVED
  ],
  [SERVICE_STATUSES.TEMPORARILY_UNAVAILABLE]: [
    SERVICE_STATUSES.ACTIVE,
    SERVICE_STATUSES.INACTIVE,
    SERVICE_STATUSES.ARCHIVED
  ],
  [SERVICE_STATUSES.ARCHIVED]: [SERVICE_STATUSES.INACTIVE]
});

const CATEGORY_STATUS_TRANSITIONS = Object.freeze({
  [CATEGORY_STATUSES.ACTIVE]: [CATEGORY_STATUSES.INACTIVE],
  [CATEGORY_STATUSES.INACTIVE]: [CATEGORY_STATUSES.ACTIVE]
});

/**
 * Checks whether a service status transition is permitted for the given user role.
 * Archived services can only be restored (to Inactive) by an Administrator.
 */
function isValidServiceTransition(fromStatus, toStatus, userRole) {
  if (!fromStatus || !toStatus) return false;
  if (fromStatus === toStatus) return true;

  const allowed = SERVICE_STATUS_TRANSITIONS[fromStatus] || [];
  if (!allowed.includes(toStatus)) return false;

  if (fromStatus === SERVICE_STATUSES.ARCHIVED && userRole !== USER_ROLES.ADMIN) {
    return false;
  }

  return true;
}

function isValidCategoryTransition(fromStatus, toStatus) {
  if (!fromStatus || !toStatus) return false;
  if (fromStatus === toStatus) return true;

  const allowed = CATEGORY_STATUS_TRANSITIONS[fromStatus] || [];
  return allowed.includes(toStatus);
}

module.exports = {
  SERVICE_STATUS_TRANSITIONS,
  CATEGORY_STATUS_TRANSITIONS,
  isValidServiceTransition,
  isValidCategoryTransition
};
