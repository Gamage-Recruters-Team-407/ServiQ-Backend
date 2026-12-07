const express = require("express");
const { authenticate, authorize } = require("../middlewares/auth");
const c = require("../controllers/bookingController");

const router = express.Router();
const customer = [authenticate, authorize("Customer")];
const provider = [authenticate, authorize("Service Provider")];
const admin = [authenticate, authorize("Administrator")];
const participant = [authenticate, authorize("Customer", "Service Provider", "Administrator")];

// Customer
router.post("/bookings", ...customer, c.createBooking);
router.get("/bookings", ...customer, c.listMyBookings);
router.patch("/bookings/:id", ...customer, c.modifyBooking);
router.patch("/bookings/:id/cancel", ...customer, c.cancelBooking);
// Customer / Provider / Admin (ownership checked in the service)
router.get("/bookings/:id", ...participant, c.getBooking);

// Provider
router.get("/provider/bookings", ...provider, c.listProviderBookings);
router.patch("/provider/bookings/:id/accept", ...provider, c.acceptBooking);
router.patch("/provider/bookings/:id/reject", ...provider, c.rejectBooking);

// Admin
router.get("/admin/bookings", ...admin, c.listAdminBookings);
router.get("/admin/bookings/:id", ...admin, c.getAdminBooking);

module.exports = router;