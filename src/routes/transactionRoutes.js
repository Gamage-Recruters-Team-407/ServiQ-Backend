const express = require("express");
const {
  initiateTransaction,
  confirmTransaction,
  resendConfirmationCode,
  getTransactions
} = require("../controllers/transactionController");

const router = express.Router();

router.post("/initiate", initiateTransaction);
router.post("/confirm", confirmTransaction);
router.post("/resend-code", resendConfirmationCode);
router.get("/", getTransactions);

module.exports = router;
