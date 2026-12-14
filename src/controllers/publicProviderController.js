
const customerProviderService = require("../services/publicproviderService");

const getCustomerProviderList = async (req, res, next) => {
  try {

    const providers =
      await customerProviderService.getCustomerProviderList();

    return res.status(200).json({
      success: true,

      message: "Provider list retrieved successfully",

      count: providers.length,

      data: providers
    });

  } catch (error) {
    console.error("Public Provider Controller Error:", error);

    next(error);
  }
};

module.exports = {
  getCustomerProviderList
};
