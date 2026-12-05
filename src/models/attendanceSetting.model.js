const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "AttendanceSetting",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      officeStartTime: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "09:30" },
      officeEndTime: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "17:30" },
      lateGraceMinutes: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 15 },
      dailyHoursCap: { type: DataTypes.DECIMAL(4, 2), allowNull: false, defaultValue: 8.0 },
      timezone: { type: DataTypes.STRING(64), allowNull: false, defaultValue: "Asia/Kolkata" },
      workingDays: { type: DataTypes.STRING(32), allowNull: false, defaultValue: "1,2,3,4,5,6" },
      sickLeaveQuota: { type: DataTypes.DECIMAL(5, 1), allowNull: false, defaultValue: 0.0 },
      casualLeaveQuota: { type: DataTypes.DECIMAL(5, 1), allowNull: false, defaultValue: 0.0 },
      earnedLeaveQuota: { type: DataTypes.DECIMAL(5, 1), allowNull: false, defaultValue: 0.0 },
      lateToHalfDayThreshold: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 0 },
      allowedOfficeIps: { type: DataTypes.STRING(500), allowNull: true },
      missedCheckoutReminderMinutes: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 60 },
      secondFourthSaturdayOff: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      birthdayHolidayEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      geoFencingEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      geoFenceEnforcement: { type: DataTypes.ENUM("FLAG", "BLOCK"), allowNull: false, defaultValue: "FLAG" },
      officeLatitude: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      officeLongitude: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      officeRadiusMeters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 200 },
      ipRestrictionEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      ipRestrictionMode: { type: DataTypes.ENUM("FLAG", "BLOCK"), allowNull: false, defaultValue: "FLAG" },
      allowedWifiSsids: { type: DataTypes.STRING(500), allowNull: true },
      selfieRequiredOnCheckIn: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      selfieRequiredMode: {
        type: DataTypes.ENUM("ALL", "WFO_ONLY", "FIELD_ONLY", "OUTSIDE_FENCE"),
        allowNull: false,
        defaultValue: "ALL",
      },
      faceVerificationEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      hrDigestEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      hrDigestTime: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "10:30" },
      hrDigestEmails: { type: DataTypes.STRING(1000), allowNull: true },
      hrDigestWhatsappNumbers: { type: DataTypes.STRING(1000), allowNull: true },
      emailNotificationsEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      whatsappNotificationsEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      pfWageCeiling: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 15000.0 },
      esicWageCeiling: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 21000.0 },
      defaultPtState: { type: DataTypes.STRING(32), allowNull: false, defaultValue: "MH" },
      updatedById: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
    },
    {
      tableName: "attendance_settings",
      timestamps: true,
      underscored: true,
    }
  );
};
