
import express from "express";
import Order from "../models/Order.js";

const router = express.Router();

/**
 * GET /api/reports
 *
 * Firebase auth is handled in server.js.
 *
 * Supports:
 * - firebaseUid based users
 * - old email based users
 * - automatic migration of old orders
 * - pagination
 * - EliteWorks similarity and AI percentages
 * - EliteWorks viewer URL and expiry
 */
router.get("/", async (req, res) => {
  try {
    /* AUTH CHECK */

    if (!req.firebaseUser) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized"
      });
    }

    const { uid, email } = req.firebaseUser;

    /* PAGINATION */

    const page = Math.max(
      parseInt(req.query.page, 10) || 1,
      1
    );

    // Keep existing maximum of 5 reports per page.
    const limit = 5;
    const skip = (page - 1) * limit;

    /* USER FILTER */

    const userFilter = {
      $or: [
        { firebaseUid: uid },
        { email: email }
      ]
    };

    /* TOTAL REPORTS */

    const total = await Order.countDocuments(userFilter);

    const totalPages = Math.ceil(total / limit);

    /* FETCH REPORTS */

    const reports = await Order.find(userFilter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    /* MIGRATE OLD ORDERS */

    const unmigratedIds = reports
      .filter(report => !report.firebaseUid)
      .map(report => report._id);

    if (unmigratedIds.length > 0) {
      await Order.updateMany(
        {
          _id: { $in: unmigratedIds },
          $or: [
            { firebaseUid: null },
            { firebaseUid: { $exists: false } }
          ]
        },
        {
          $set: { firebaseUid: uid }
        }
      );

      console.log(
        `Migrated ${unmigratedIds.length} orders to firebaseUid`
      );
    }

    /* FORMAT DASHBOARD RESPONSE */

    const formattedReports = reports.map(report => ({
      ...report,

      // EliteWorks scores, e.g. "7%" and "60%".
      ai: report.ai ?? null,
      similarity: report.similarity ?? null,

      // Viewer URL from the EliteWorks response.
      viewerUrl: report.viewerUrl ?? null,

      // Expiry from reports.expires_at.
      reportsExpiresAt: report.reportsExpiresAt ?? null,

      // Report availability.
      aiReportAvailable:
        report.aiReportAvailable ?? false,

      similarityReportAvailable:
        report.similarityReportAvailable ?? false,

      // Existing uploaded PDF report objects.
      aiReport: report.aiReport ?? null,
      plagReport: report.plagReport ?? null,

      status: report.status ?? "pending"
    }));

    /* RESPONSE */

    return res.json({
      success: true,
      reports: formattedReports,
      total,
      page,
      limit,
      totalPages
    });

  } catch (err) {
    console.error("Fetch reports error:", err);

    return res.status(500).json({
      success: false,
      error: "Failed to fetch reports"
    });
  }
});

export default router;
