const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "AttendanceShift",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      name: { type: DataTypes.STRING(80), allowNull: false },
      department: { type: DataTypes.STRING(100), allowNull: true },
      startTime: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "09:30" },
      endTime: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "17:30" },
      lateGraceMinutes: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 15 },
      dailyHoursCap: { type: DataTypes.DECIMAL(4, 2), allowNull: false, defaultValue: 8.0 },
      isDefault: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      shiftType: {
        type: DataTypes.ENUM("DAY", "EVENING", "NIGHT", "ROTATIONAL", "HAZARDOUS", "FIELD"),
        allowNull: false,
        defaultValue: "DAY",
      },
      isNightShift: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      isHazardous: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      nightAllowancePerDay: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0.0 },
      fieldAllowancePerDay: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0.0 },
      hazardousAllowancePerDay: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0.0 },
      overtimeMultiplier: { type: DataTypes.DECIMAL(4, 2), allowNull: false, defaultValue: 1.5 },
      minHoursForAllowance: { type: DataTypes.DECIMAL(4, 2), allowNull: false, defaultValue: 4.0 },
      createdById: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
    },
    {
      tableName: "attendance_shifts",
      timestamps: true,
      underscored: true,
    }
  );
};
