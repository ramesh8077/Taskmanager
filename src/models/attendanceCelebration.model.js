const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "AttendanceCelebration",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      userId: { type: DataTypes.INTEGER, allowNull: false, references: { model: "users", key: "id" } },
      celebrationType: {
        type: DataTypes.ENUM("BIRTHDAY", "ANNIVERSARY"),
        allowNull: false,
      },
      celebrationDate: { type: DataTypes.DATEONLY, allowNull: false },
      yearsCount: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true },
      chatMessageId: { type: DataTypes.INTEGER, allowNull: true, references: { model: "chat_messages", key: "id" } },
    },
    {
      tableName: "attendance_celebrations",
      timestamps: true,
      underscored: true,
    }
  );
};
