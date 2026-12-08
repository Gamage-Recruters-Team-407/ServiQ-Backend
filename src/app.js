
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const path = require("path");

const routes = require("./routes");
const authRoutes = require("./routes/authRoutes");
const customerRoutes = require("./routes/customerRoutes");
const availabilityRoutes = require("./routes/provavailabilityRoutes");
const providerAdminRoutes = require("./routes/providerAdminRoutes");
const adminRoutes = require("./routes/admin.routes");
const transactionRoutes = require("./routes/transactionRoutes");
const providerRoutes = require("./routes/providerRoutes");
// dev 4
const categoryRoutes = require("./routes/categoryRoutes");
const serviceRoutes = require("./routes/serviceRoutes");
// dev 7
const bookingRoutes = require("./routes/bookingRoutes");
const { notFoundHandler, errorHandler } = require("./middlewares/errorMiddleware");
const reviewRoutes = require("./routes/reviewModule");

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
app.use("/api/admin/providers", providerAdminRoutes);
app.use("/api/admin", adminRoutes);

app.use("/api/transactions", transactionRoutes);
app.use("/api/providers", providerRoutes);
// dev 4
app.use("/api/categories", categoryRoutes);
app.use("/api/service-categories", categoryRoutes);
app.use("/api/services", serviceRoutes);
//dev 7
app.use("/api/reviews", reviewRoutes);
app.use("/api", bookingRoutes);

// Other module routes (notifications, commissions, commission rules)
app.use("/api", routes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
