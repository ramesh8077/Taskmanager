const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "AttendancePreference",
    {
      userId: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        allowNull: false,
        references: { model: "users", key: "id" },
      },
      autoCheckIn: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      shiftId: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: "attendance_shifts", key: "id" },
      },
      preferredWorkMode: {
        type: DataTypes.ENUM("WFO", "WFH", "FIELD"),
        allowNull: false,
        defaultValue: "WFO",
      },
      dateOfBirth: {
        type: DataTypes.DATEONLY,
        allowNull: true,
      },
      whatsappNumber: {
        type: DataTypes.STRING(32),
        allowNull: true,
      },
      notifyInApp: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      notifyEmail: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      notifyWhatsapp: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      faceProfilePhoto: {
        type: DataTypes.TEXT("long"),
        allowNull: true,
      },
      faceEnrolledAt: {
        type: DataTypes.DATE,
        allowNull: true,
      },
    },
    {
      tableName: "attendance_preferences",
      timestamps: true,
      underscored: true,
    }
  );
};
