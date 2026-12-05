const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "TimesheetEntry",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      userId: { type: DataTypes.INTEGER, allowNull: false, references: { model: "users", key: "id" } },
      workDate: { type: DataTypes.DATEONLY, allowNull: false },
      attendanceRecordId: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "attendance_records", key: "id" },
      },
      projectId: { type: DataTypes.INTEGER, allowNull: true, references: { model: "projects", key: "id" } },
      taskId: { type: DataTypes.INTEGER, allowNull: true, references: { model: "tasks", key: "id" } },
      clientName: { type: DataTypes.STRING(150), allowNull: true },
      workDescription: { type: DataTypes.TEXT, allowNull: false },
      minutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 60 },
      hours: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 1.0 },
      isBillable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      hourlyRate: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0.0 },
      billableAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0.0 },
      status: {
        type: DataTypes.ENUM("DRAFT", "SUBMITTED", "APPROVED", "REJECTED"),
        allowNull: false,
        defaultValue: "SUBMITTED",
      },
      reviewedById: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
      reviewNote: { type: DataTypes.TEXT, allowNull: true },
      reviewedAt: { type: DataTypes.DATE, allowNull: true },
    },
    {
      tableName: "timesheet_entries",
      timestamps: true,
      underscored: true,
    }
  );
};
