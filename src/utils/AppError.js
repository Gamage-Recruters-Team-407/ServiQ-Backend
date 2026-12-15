
class AppError extends Error {
  constructor(message, statusCode = 500, codeOrDetails = "INTERNAL_ERROR", details = null) {
    super(message);

    this.name = "AppError";
    this.statusCode = statusCode;

    // Support both constructor styles:
    // new AppError(message, statusCode, details)
    // new AppError(message, statusCode, code, details)
    if (typeof codeOrDetails === "string") {
      this.code = codeOrDetails;
      this.details = details;
    } else {
      this.code = "INTERNAL_ERROR";
      this.details = codeOrDetails;
    }

    this.isOperational = true;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

module.exports = AppError;
