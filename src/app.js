
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const path = require("path");

const routes = require("./routes");
const authRoutes = require("./routes/authRoutes");
const customerRoutes = require("./routes/customerRoutes");
const aiRoutes = require("./routes/aiRoutes");
const providerScheduleRoutes = require("./routes/providerScheduleRoutes");
const providerAdminRoutes = require("./routes/providerAdminRoutes");
const adminRoutes = require("./routes/admin.routes");
const serviceProgressRoutes = require("./routes/serviceProgressRoutes");
const transactionRoutes = require("./routes/transactionRoutes");
const providerRoutes = require("./routes/providerRoutes");
// dev 4
const categoryRoutes = require("./routes/categoryRoutes");
const serviceRoutes = require("./routes/serviceRoutes");
const disputeRoutes = require("./routes/disputeRoutes");
const publicProviderRoutes = require("./routes/publicProviderRoutes");
const discoveryRoutes = require("./routes/discoveryRoutes");
// dev 7
const bookingRoutes = require("./routes/bookingRoutes");
// dev 15
const {
  earningsRouter,
  providerEarningsRouter,
  adminEarningsRouter
} = require("./routes/earnings.routes");
const { notFoundHandler, errorHandler } = require("./middlewares/errorMiddleware");
const reviewRoutes = require("./routes/reviewModule");
const messagesRoutes = require("./routes/messages.routes");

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
app.use("/api/ai", aiRoutes);
app.use("/api/schedules", providerScheduleRoutes);
app.use("/api/admin/providers", providerAdminRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/service-progress", serviceProgressRoutes);
app.use("/api/admin", aiRoutes.adminAIRouter);

app.use("/api/transactions", transactionRoutes);
// dev 4
app.use("/api/categories", categoryRoutes);
app.use("/api/service-categories", categoryRoutes);
app.use("/api/services", serviceRoutes);
app.use("/api", discoveryRoutes);
app.use("/api/providers", providerRoutes);
//dev 7
app.use("/api/reviews", reviewRoutes);
app.use("/api/messages", messagesRoutes);
app.use("/api/publicproviders", publicProviderRoutes);

// dev 7
app.use("/api", bookingRoutes);
app.use("/api/disputes", disputeRoutes);
app.use("/api/earnings", earningsRouter);
app.use("/api/providers", providerEarningsRouter);
app.use("/api/admin/earnings", adminEarningsRouter);

// Other module routes (notifications, commissions, commission rules)
app.use("/api", routes);
app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
