module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable("attendance_streak_histories", {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
      },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "users", key: "id" },
        onDelete: "CASCADE",
      },
      month: {
        type: Sequelize.STRING(7),
        allowNull: false,
      },
      currentStreak: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      bestStreak: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      createdAt: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
      },
      updatedAt: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
      },
    });

    const indexes = await queryInterface.showIndex("attendance_streak_histories");
    if (!indexes.some((index) => index.name === "attendance_streak_histories_user_month_uq")) {
      await queryInterface.addIndex("attendance_streak_histories", ["userId", "month"], {
        unique: true,
        name: "attendance_streak_histories_user_month_uq",
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable("attendance_streak_histories");
  },
};
