const { DataTypes } = require("sequelize");

module.exports = {
  async up(queryInterface) {
    const existing = new Set(
      (await queryInterface.showAllTables()).map((table) =>
        typeof table === "string" ? table : table.tableName
      )
    );

    if (!existing.has("attendance_celebrations")) {
      await queryInterface.createTable("attendance_celebrations", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        user_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: "users", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        celebration_type: {
          type: DataTypes.ENUM("BIRTHDAY", "ANNIVERSARY"),
          allowNull: false,
        },
        celebration_date: {
          type: DataTypes.DATEONLY,
          allowNull: false,
        },
        years_count: {
          type: DataTypes.SMALLINT.UNSIGNED,
          allowNull: true,
        },
        chat_message_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "chat_messages", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      });

      await queryInterface.addIndex(
        "attendance_celebrations",
        ["user_id", "celebration_type", "celebration_date"],
        { unique: true, name: "attendance_celebrations_uidx" }
      );
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable("attendance_celebrations");
  },
};
