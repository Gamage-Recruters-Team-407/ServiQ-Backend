const express = require("express");
const { USER_ROLES } = require("../constants/enums");
const { aiController } = require("../controllers/aiController");
const {
  authenticate,
  authorizeRoles,
  validateBody
} = require("../middlewares/authMiddleware");
const { createRateLimiter } = require("../middlewares/rateLimiter");
const {
  parseQuerySchema,
  assistantMessageSchema
} = require("../validations/aiValidation");

function createAIRouter({
  controller = aiController,
  rateLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 30,
    message: "Too many AI search requests. Please wait a minute and try again."
  })
} = {}) {
  const router = express.Router();

  router.use(rateLimiter);

  router.post("/search", validateBody(parseQuerySchema), controller.search);
  router.get("/recommendations", controller.recommendations);
  router.post("/assist", validateBody(assistantMessageSchema), controller.assist);

  return router;
}

function createAdminAIRouter({
  controller = aiController,
  authenticateMiddleware = authenticate,
  authorizeRolesMiddleware = authorizeRoles
} = {}) {
  const router = express.Router();

  router.get(
    "/ai-monitoring",
    authenticateMiddleware,
    authorizeRolesMiddleware(USER_ROLES.ADMIN),
    controller.monitoring
  );

  return router;
}

module.exports = createAIRouter();
module.exports.createAIRouter = createAIRouter;
module.exports.adminAIRouter = createAdminAIRouter();
module.exports.createAdminAIRouter = createAdminAIRouter;
