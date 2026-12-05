const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "NotificationLog",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      userId: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
      channel: {
        type: DataTypes.ENUM("IN_APP", "EMAIL", "WHATSAPP"),
        allowNull: false,
      },
      eventType: { type: DataTypes.STRING(60), allowNull: false },
      recipient: { type: DataTypes.STRING(191), allowNull: false },
      subject: { type: DataTypes.STRING(255), allowNull: true },
      message: { type: DataTypes.TEXT, allowNull: false },
      status: {
        type: DataTypes.ENUM("SENT", "SIMULATED", "FAILED", "SKIPPED"),
        allowNull: false,
        defaultValue: "SENT",
      },
      errorMessage: { type: DataTypes.STRING(500), allowNull: true },
      dedupeKey: { type: DataTypes.STRING(191), allowNull: true },
      metadata: { type: DataTypes.TEXT, allowNull: true },
    },
    {
      tableName: "notification_logs",
      timestamps: true,
      underscored: true,
    }
  );
};
