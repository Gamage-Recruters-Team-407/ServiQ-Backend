const adminUserService = require("../services/adminUser.service");

async function listUsers(req, res) {
  const result = await adminUserService.listUsers(req.validatedQuery);
  res.status(200).json({
    success: true,
    data: result.users,
    pagination: result.pagination
  });
}

async function getUserDetails(req, res) {
  const result = await adminUserService.getUserDetails(req.params.userId);
  res.status(200).json({
    success: true,
    data: result
  });
}

async function updateUserStatus(req, res) {
  const updatedUser = await adminUserService.updateUserStatus({
    userId: req.params.userId,
    status: req.body.status,
    reason: req.body.reason,
    req
  });

  res.status(200).json({
    success: true,
    message: "User account status updated successfully",
    data: updatedUser
  });
}

async function reviewProviderVerification(req, res) {
  const updatedProvider = await adminUserService.reviewProviderVerification({
    providerId: req.params.providerId,
    verification_status: req.body.verification_status,
    account_status: req.body.account_status,
    reason: req.body.reason,
    req
  });

  res.status(200).json({
    success: true,
    message: "Provider verification status updated successfully",
    data: updatedProvider
  });
}

async function getProviderBookingCounts(req, res) {
  const actor = { type: "admin", userId: String(req.user._id ?? req.user.id) };
  const data = await adminUserService.getProviderBookingCounts(actor);
  res.status(200).json({ success: true, data });
}

async function getProviderCategoryNames(req, res) {
  const data = await adminUserService.getProviderCategoryNames();
  res.status(200).json({ success: true, data });
}

module.exports = {
  listUsers,
  getProviderBookingCounts,
  getProviderCategoryNames,
  getUserDetails,
  updateUserStatus,
  reviewProviderVerification
};
