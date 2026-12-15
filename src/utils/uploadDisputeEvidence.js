
const cloudinary = require("../config/cloudinary");
const path = require("path");

const uploadDisputeEvidence = (file, disputeId) => {
  return new Promise((resolve, reject) => {
    const extension = path.extname(file.originalname).toLowerCase();

    const resourceType =
      file.mimetype === "application/pdf" ? "raw" : "image";

    const publicId =
      `dispute_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: `service-provider-finder/disputes/${disputeId}`,
        public_id: publicId,
        resource_type: resourceType,
        type: "authenticated",
        access_mode: "authenticated",
        overwrite: false,
        tags: ["dispute-evidence"]
      },
      (error, result) => {
        if (error) {
          return reject(error);
        }

        resolve({
          file_name: file.originalname,
          file_url: result.secure_url,
          public_id: result.public_id,
          resource_type: result.resource_type,
          format: result.format,
          file_size: result.bytes
        });
      }
    );

    uploadStream.end(file.buffer);
  });
};

module.exports = uploadDisputeEvidence;
