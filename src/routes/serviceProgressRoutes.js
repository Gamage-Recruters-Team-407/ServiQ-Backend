const express = require("express");
const { authenticate } = require("../middlewares/authMiddleware");
const {
  confirmCompletion,
  listMyProgress,
  updateProgress
} = require("../controllers/serviceProgressController");

const router = express.Router();

router.use(authenticate);
router.get("/", listMyProgress);
router.patch("/:bookingId", updateProgress);
router.post("/:bookingId/confirm", confirmCompletion);

module.exports = router;
