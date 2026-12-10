const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const path = require("path");

const authRoutes = require("./routes/authRoutes");
const customerRoutes = require("./routes/customerRoutes");
const availabilityRoutes = require("./routes/provavailabilityRoutes");
const adminRoutes = require("./routes/admin.routes");
const providerRoutes = require("./routes/providerRoutes");
// dev 7
const bookingRoutes = require("./routes/bookingRoutes");
// dev 15
const {
  earningsRouter,
  providerEarningsRouter,
  adminEarningsRouter
} = require("./routes/earnings.routes");
const { notFoundHandler, errorHandler } = require("./middlewares/errorMiddleware");

const app = express();

app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:3000"
}));
app.use(express.json());
app.use(morgan("dev"));
app.use(
  "/uploads",
  (req, res, next) => {
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    next();
  },
  express.static(path.join(process.cwd(), "uploads"))
);


app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "serviQ backend is running"
  });
});

app.use("/api/auth", authRoutes);
app.use("/api/customers/profile", customerRoutes);
app.use("/api/availability", availabilityRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/providers", providerRoutes);

app.use("/api", bookingRoutes);
// dev 15
app.use("/api/earnings", earningsRouter);
app.use("/api/providers", providerEarningsRouter);
app.use("/api/admin/earnings", adminEarningsRouter);
app.use(notFoundHandler);
app.use(errorHandler);
module.exports = app;
