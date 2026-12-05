const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "AttendanceHoliday",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      holidayDate: { type: DataTypes.DATEONLY, allowNull: false, unique: true },
      name: { type: DataTypes.STRING(120), allowNull: false },
      holidayType: {
        type: DataTypes.ENUM("PUBLIC", "COMPANY", "FESTIVAL"),
        allowNull: false,
        defaultValue: "PUBLIC",
      },
      isOptional: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      createdById: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
    },
    {
      tableName: "attendance_holidays",
      timestamps: true,
      underscored: true,
    }
  );
};
