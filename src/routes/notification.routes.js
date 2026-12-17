const express = require("express");
const AppError = require("../utils/AppError");
const { authenticate } = require("../middlewares/auth");
const v = require("../validations/notification.validation");
const c = require("../controllers/notification.controller");

const router = express.Router();

const validateNotification = (schemas) => (req, res, next) => {
  req.valid = req.valid || {};
  for (const key of ["params", "query", "body"]) {
    if (!schemas[key]) continue;
    const result = schemas[key].safeParse(req[key] ?? {});
    if (!result.success) {
      return next(new AppError("Validation failed", 400, "VALIDATION_ERROR"));
    }
    req.valid[key] = result.data;
  }
  return next();
};

router.use(authenticate);

// GET   /api/notifications?status=unread|read&event_type=&page=&limit=
// PATCH /api/notifications/read-all        (declared before /:id routes)
// PATCH /api/notifications/:id/read
// PATCH /api/notifications/:id/unread
router.get("/", validateNotification({ query: v.listQuery }), c.list);
router.patch("/read-all", c.markAllRead);
router.patch("/:id/read", validateNotification({ params: v.idParam }), c.markRead);
router.patch("/:id/unread", validateNotification({ params: v.idParam }), c.markUnread);

module.exports = router;
