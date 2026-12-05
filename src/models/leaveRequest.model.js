const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "LeaveRequest",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      userId: { type: DataTypes.INTEGER, allowNull: false, references: { model: "users", key: "id" } },
      leaveType: {
        type: DataTypes.ENUM("SICK", "CASUAL", "EARNED", "PERSONAL", "OTHER"),
        allowNull: false,
      },
      durationType: {
        type: DataTypes.ENUM("FULL_DAY", "HALF_DAY"),
        allowNull: false,
        defaultValue: "FULL_DAY",
      },
      startDate: { type: DataTypes.DATEONLY, allowNull: false },
      endDate: { type: DataTypes.DATEONLY, allowNull: false },
      totalDays: { type: DataTypes.DECIMAL(4, 1), allowNull: false },
      reason: { type: DataTypes.TEXT, allowNull: false },
      status: {
        type: DataTypes.ENUM("PENDING", "APPROVED", "REJECTED", "CANCELLED"),
        allowNull: false,
        defaultValue: "PENDING",
      },
      reviewedById: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
      reviewNote: { type: DataTypes.TEXT, allowNull: true },
      reviewedAt: { type: DataTypes.DATE, allowNull: true },
    },
    {
      tableName: "leave_requests",
      timestamps: true,
      underscored: true,
    }
  );
};
