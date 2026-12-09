const adminServiceOversight = require("../services/adminServiceOversight.service");

async function listServices(req, res) {
  const result = await adminServiceOversight.listServices(req.validatedQuery);
  res.status(200).json({
    success: true,
    data: result.services,
    pagination: result.pagination,
    summary: result.summary
  });
}

async function updateServiceStatus(req, res) {
  const service = await adminServiceOversight.updateServiceStatus({
    serviceId: req.params.serviceId,
    status: req.body.status,
    reason: req.body.reason,
    req
  });
  res.status(200).json({
    success: true,
    message: `Service status updated to ${service.status}`,
    data: service
  });
}

async function listCategories(req, res) {
  const result = await adminServiceOversight.listCategories(req.validatedQuery);
  res.status(200).json({
    success: true,
    data: result.categories,
    pagination: result.pagination,
    summary: result.summary
  });
}

async function updateCategoryStatus(req, res) {
  const category = await adminServiceOversight.updateCategoryStatus({
    categoryId: req.params.categoryId,
    status: req.body.status,
    reason: req.body.reason,
    req
  });
  res.status(200).json({
    success: true,
    message: `Category status updated to ${category.status}`,
    data: category
  });
}

module.exports = {
  listServices,
  updateServiceStatus,
  listCategories,
  updateCategoryStatus
};
