const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "AttendanceRequest",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      userId: { type: DataTypes.INTEGER, allowNull: false, references: { model: "users", key: "id" } },
      attendanceDate: { type: DataTypes.DATEONLY, allowNull: false },
      sessionId: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "attendance_sessions", key: "id" },
      },
      correctionType: {
        type: DataTypes.ENUM("MISSED_CHECK_IN", "MISSED_CHECK_OUT", "CORRECT_SESSION"),
        allowNull: false,
      },
      requestedCheckIn: { type: DataTypes.STRING(8), allowNull: true },
      requestedCheckOut: { type: DataTypes.STRING(8), allowNull: true },
      reason: { type: DataTypes.TEXT, allowNull: false },
      status: {
        type: DataTypes.ENUM("PENDING", "APPROVED", "REJECTED"),
        allowNull: false,
        defaultValue: "PENDING",
      },
      reviewedById: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
      reviewNote: { type: DataTypes.TEXT, allowNull: true },
      reviewedAt: { type: DataTypes.DATE, allowNull: true },
    },
    {
      tableName: "attendance_requests",
      timestamps: true,
      underscored: true,
    }
  );
};
