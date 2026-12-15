
const cloudinary = require("../config/cloudinary");

const deleteDisputeEvidence = async (publicId, resourceType) => {
  if (!publicId || !resourceType) {
    throw new Error("Cloudinary public ID and resource type are required.");
  }

  const result = await cloudinary.uploader.destroy(publicId, {
    resource_type: resourceType,
    type: "authenticated",
    invalidate: true
  });

  if (result.result !== "ok" && result.result !== "not found") {
    throw new Error("Failed to delete dispute evidence from Cloudinary.");
  }

  return result;
};

module.exports = deleteDisputeEvidence;
