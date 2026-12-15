const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "AttendanceRecord",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      userId: { type: DataTypes.INTEGER, allowNull: false, references: { model: "users", key: "id" } },
      attendanceDate: { type: DataTypes.DATEONLY, allowNull: false },
      status: {
        type: DataTypes.ENUM("PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "LATE"),
        allowNull: false,
        defaultValue: "PRESENT",
      },
      workMode: {
        type: DataTypes.ENUM("WFO", "WFH", "FIELD"),
        allowNull: false,
        defaultValue: "WFO",
      },
      firstCheckInAt: { type: DataTypes.DATE, allowNull: true },
      lastCheckOutAt: { type: DataTypes.DATE, allowNull: true },
      totalMinutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      breakMinutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      overtimeMinutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      deficitMinutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      lateByMinutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      lateCoveredMinutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      coverStatus: {
        type: DataTypes.ENUM("NONE", "COVERED", "PARTIAL", "UNCOVERED"),
        allowNull: false,
        defaultValue: "NONE",
      },
      workModesSummary: { type: DataTypes.STRING(40), allowNull: true },
      isEarlyOut: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      isCompOffEligible: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      checkInIp: { type: DataTypes.STRING(64), allowNull: true },
      locationLabel: { type: DataTypes.STRING(120), allowNull: true },
      ipVerified: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      shiftId: { type: DataTypes.INTEGER, allowNull: true, references: { model: "attendance_shifts", key: "id" } },
      checkInLat: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      checkInLng: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      checkOutLat: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      checkOutLng: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      gpsDistanceMeters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      geoVerified: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      geoStatus: {
        type: DataTypes.ENUM("VERIFIED", "OUTSIDE_FENCE", "NO_GPS", "NOT_REQUIRED"),
        allowNull: false,
        defaultValue: "NOT_REQUIRED",
      },
      matchedSiteName: { type: DataTypes.STRING(120), allowNull: true },
      wifiSsid: { type: DataTypes.STRING(120), allowNull: true },
      selfieVerified: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      faceVerificationStatus: {
        type: DataTypes.ENUM("VERIFIED", "PENDING_REVIEW", "FLAGGED", "NOT_REQUIRED"),
        allowNull: false,
        defaultValue: "NOT_REQUIRED",
      },
      nightAllowanceAmount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0.0 },
      fieldAllowanceAmount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0.0 },
      hazardousAllowanceAmount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0.0 },
      totalAllowanceAmount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0.0 },
      notes: { type: DataTypes.TEXT, allowNull: true },
      updatedById: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
    },
    {
      tableName: "attendance_records",
      timestamps: true,
      underscored: true,
    }
  );
};
