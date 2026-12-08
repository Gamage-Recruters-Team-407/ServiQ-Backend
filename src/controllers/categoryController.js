const { categoryService } = require("../services/categoryService");

function createCategoryController(service = categoryService) {
  async function listCategories(req, res, next) {
    try {
      const query = req.validated?.query || req.query;
      const result = await service.listCategories(query, req.user || null);
      return res.status(200).json({
        success: true,
        data: result.categories,
        pagination: result.pagination
      });
    } catch (error) {
      return next(error);
    }
  }

  async function getCategoryById(req, res, next) {
    try {
      const id = req.validated?.params?.id || req.params.id;
      const category = await service.getCategoryById(id, req.user || null);
      return res.status(200).json({
        success: true,
        data: category
      });
    } catch (error) {
      return next(error);
    }
  }

  async function createCategory(req, res, next) {
    try {
      const body = req.validated?.body || req.validatedBody || req.body;
      const category = await service.createCategory(body, req);
      return res.status(201).json({
        success: true,
        message: "Service category created successfully",
        data: category
      });
    } catch (error) {
      return next(error);
    }
  }

  async function updateCategory(req, res, next) {
    try {
      const id = req.validated?.params?.id || req.params.id;
      const body = req.validated?.body || req.validatedBody || req.body;
      const category = await service.updateCategory(id, body, req);
      return res.status(200).json({
        success: true,
        message: "Service category updated successfully",
        data: category
      });
    } catch (error) {
      return next(error);
    }
  }

  async function updateCategoryStatus(req, res, next) {
    try {
      const id = req.validated?.params?.id || req.params.id;
      const body = req.validated?.body || req.validatedBody || req.body;
      const category = await service.updateCategoryStatus(id, body, req);
      return res.status(200).json({
        success: true,
        message: "Service category status updated successfully",
        data: category
      });
    } catch (error) {
      return next(error);
    }
  }

  async function deleteCategory(req, res, next) {
    try {
      const id = req.validated?.params?.id || req.params.id;
      const result = await service.deleteCategory(id, req);
      return res.status(200).json({
        success: true,
        message: "Service category deleted successfully",
        data: result
      });
    } catch (error) {
      return next(error);
    }
  }

  return {
    listCategories,
    getCategoryById,
    createCategory,
    updateCategory,
    updateCategoryStatus,
    deleteCategory
  };
}

const categoryController = createCategoryController();

module.exports = {
  createCategoryController,
  categoryController
};
