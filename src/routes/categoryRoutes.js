const express = require("express");
const { categoryController } = require("../controllers/categoryController");
const {
  authenticate,
  optionalAuthenticate,
  authorizeRoles
} = require("../middlewares/authMiddleware");
const { USER_ROLES } = require("../constants/enums");
const {
  categoryIdParamSchema,
  createCategorySchema,
  updateCategorySchema,
  updateCategoryStatusSchema,
  listCategoriesQuerySchema,
  validateSource
} = require("../validations/categoryValidation");

function createCategoryRouter({
  controller = categoryController,
  authMiddleware = authenticate,
  optionalAuthMiddleware = optionalAuthenticate
} = {}) {
  const router = express.Router();

  // Public / authenticated browsing (customers see Active only; admins can view all)
  router.get(
    "/",
    optionalAuthMiddleware,
    validateSource(listCategoriesQuerySchema, "query"),
    controller.listCategories
  );

  router.get(
    "/:id",
    optionalAuthMiddleware,
    validateSource(categoryIdParamSchema, "params"),
    controller.getCategoryById
  );

  // Administrator category management (SRS §9.2, FR-SVC-002, FR-ADM-004)
  router.post(
    "/",
    authMiddleware,
    authorizeRoles(USER_ROLES.ADMIN),
    validateSource(createCategorySchema, "body"),
    controller.createCategory
  );

  router.put(
    "/:id",
    authMiddleware,
    authorizeRoles(USER_ROLES.ADMIN),
    validateSource(categoryIdParamSchema, "params"),
    validateSource(updateCategorySchema, "body"),
    controller.updateCategory
  );

  router.patch(
    "/:id/status",
    authMiddleware,
    authorizeRoles(USER_ROLES.ADMIN),
    validateSource(categoryIdParamSchema, "params"),
    validateSource(updateCategoryStatusSchema, "body"),
    controller.updateCategoryStatus
  );

  router.delete(
    "/:id",
    authMiddleware,
    authorizeRoles(USER_ROLES.ADMIN),
    validateSource(categoryIdParamSchema, "params"),
    controller.deleteCategory
  );

  return router;
}

module.exports = createCategoryRouter();
module.exports.createCategoryRouter = createCategoryRouter;
