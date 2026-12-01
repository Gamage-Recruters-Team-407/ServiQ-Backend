const adminUserService = require("../services/adminUser.service");

async function listUsers(req, res) {
  const result = await adminUserService.listUsers(req.query);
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

module.exports = {
  listUsers,
  getUserDetails,
  updateUserStatus,
  reviewProviderVerification
};
