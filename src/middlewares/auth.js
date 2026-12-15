
const jwt = require("jsonwebtoken");
const AppError = require("../utils/AppError");
const { USER_STATUSES } = require("../constants/enums");
const User = require("../models/User");
const Provider = require("../models/Provider");

const authenticate = async (req, res, next) => {
  const [scheme, token] = (req.headers.authorization || "").split(" ");

  if (scheme !== "Bearer" || !token) {
    throw new AppError("Authentication required", 401, "UNAUTHENTICATED");
  }

  if (!process.env.JWT_SECRET) {
    throw new AppError("Server authentication is not configured", 500, "AUTH_NOT_CONFIGURED");
  }

  let payload;

  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      throw new AppError("Session expired", 401, "TOKEN_EXPIRED");
    }
    throw new AppError("Invalid token", 401, "INVALID_TOKEN");
  }

  const user = await User.findById(payload.id || payload.sub)
    .select("user_role account_status");

  if (!user) {
    throw new AppError("Account not found", 401, "UNAUTHENTICATED");
  }

  if (user.account_status !== USER_STATUSES.ACTIVE) {
    throw new AppError("Account is not active", 403, "ACCOUNT_NOT_ACTIVE");
  }

  req.user = {
    id: String(user._id),
    role: user.user_role,
    account_status: user.account_status
  };

  next();
};

const authorize = (...roles) => (req, res, next) => {
  if (!req.user) {
    throw new AppError("Authentication required", 401, "UNAUTHENTICATED");
  }

  if (roles.length && !roles.includes(req.user.role)) {
    throw new AppError("You do not have permission to perform this action", 403, "FORBIDDEN");
  }

  next();
};

// Attach the logged-in provider's profile to the request.
const attachProvider = async (req, res, next) => {
  const provider = await Provider.findOne({ user_id: req.user.id });

  if (!provider) {
    throw new AppError("Provider profile not found", 404, "PROVIDER_NOT_FOUND");
  }

  req.provider = provider;

  next();
};

module.exports = {
  authenticate,
  authorize,
  attachProvider
};
