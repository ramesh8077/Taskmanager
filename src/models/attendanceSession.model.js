const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "AttendanceSession",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      attendanceRecordId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: "attendance_records", key: "id" },
      },
      userId: { type: DataTypes.INTEGER, allowNull: false, references: { model: "users", key: "id" } },
      sessionType: {
        type: DataTypes.ENUM("WORK", "BREAK"),
        allowNull: false,
        defaultValue: "WORK",
      },
      breakLabel: {
        type: DataTypes.ENUM("LUNCH", "SHORT", "OTHER"),
        allowNull: true,
      },
      workMode: {
        type: DataTypes.ENUM("WFO", "WFH", "FIELD"),
        allowNull: false,
        defaultValue: "WFO",
      },
      checkInAt: { type: DataTypes.DATE, allowNull: false },
      checkOutAt: { type: DataTypes.DATE, allowNull: true },
      durationMinutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      source: {
        type: DataTypes.ENUM("MANUAL", "AUTO", "CORRECTION"),
        allowNull: false,
        defaultValue: "MANUAL",
      },
      checkInIp: { type: DataTypes.STRING(64), allowNull: true },
      locationLabel: { type: DataTypes.STRING(120), allowNull: true },
      latitude: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      longitude: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      gpsAccuracyMeters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      gpsDistanceMeters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      geoVerified: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      geoStatus: {
        type: DataTypes.ENUM("VERIFIED", "OUTSIDE_FENCE", "NO_GPS", "NOT_REQUIRED"),
        allowNull: false,
        defaultValue: "NOT_REQUIRED",
      },
      matchedSiteName: { type: DataTypes.STRING(120), allowNull: true },
      wifiSsid: { type: DataTypes.STRING(120), allowNull: true },
      ipVerified: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      hasSelfie: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      selfieData: { type: DataTypes.TEXT("long"), allowNull: true },
      faceVerificationStatus: {
        type: DataTypes.ENUM("VERIFIED", "PENDING_REVIEW", "FLAGGED", "NOT_REQUIRED"),
        allowNull: false,
        defaultValue: "NOT_REQUIRED",
      },
      faceMatchScore: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
      notes: { type: DataTypes.STRING(500), allowNull: true },
    },
    {
      tableName: "attendance_sessions",
      timestamps: true,
      underscored: true,
    }
  );
};
