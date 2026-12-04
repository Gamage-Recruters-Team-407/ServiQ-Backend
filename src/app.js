
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const path = require("path");

const routes = require("./routes");
const authRoutes = require("./routes/authRoutes");
const customerRoutes = require("./routes/customerRoutes");
const availabilityRoutes = require("./routes/availabilityRoutes");
const adminRoutes = require("./routes/admin.routes");
const { notFoundHandler, errorHandler } = require("./middlewares/errorMiddleware");

const app = express();

app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:3000"
}));
app.use(express.json());
app.use(morgan("dev"));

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

// Other module routes (notifications, commissions, commission rules)
app.use("/api", routes);

app.use(notFoundHandler);
app.use(errorHandler);

app.use("/uploads", express.static(path.join(process.cwd(), "uploads")));

module.exports = app;
