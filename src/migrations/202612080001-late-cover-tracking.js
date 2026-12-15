const { DataTypes } = require("sequelize");

async function ensureColumn(queryInterface, table, name, definition) {
  const columns = await queryInterface.describeTable(table);
  if (!columns[name]) {
    await queryInterface.addColumn(table, name, definition);
  }
}

module.exports = {
  async up(queryInterface) {
    await ensureColumn(queryInterface, "attendance_records", "late_by_minutes", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
    });
    await ensureColumn(queryInterface, "attendance_records", "late_covered_minutes", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
    });
    await ensureColumn(queryInterface, "attendance_records", "cover_status", {
      type: DataTypes.ENUM("NONE", "COVERED", "PARTIAL", "UNCOVERED"),
      allowNull: false,
      defaultValue: "NONE",
    });
    await ensureColumn(queryInterface, "attendance_records", "work_modes_summary", {
      type: DataTypes.STRING(40),
      allowNull: true,
    });

    await ensureColumn(queryInterface, "attendance_settings", "allow_late_cover", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "max_late_cover_minutes", {
      type: DataTypes.SMALLINT.UNSIGNED,
      allowNull: false,
      defaultValue: 120,
    });
    await ensureColumn(queryInterface, "attendance_settings", "cover_minute_pool_enabled", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
  },

  async down(queryInterface) {
    for (const [table, col] of [
      ["attendance_records", "work_modes_summary"],
      ["attendance_records", "cover_status"],
      ["attendance_records", "late_covered_minutes"],
      ["attendance_records", "late_by_minutes"],
      ["attendance_settings", "cover_minute_pool_enabled"],
      ["attendance_settings", "max_late_cover_minutes"],
      ["attendance_settings", "allow_late_cover"],
    ]) {
      const cols = await queryInterface.describeTable(table);
      if (cols[col]) {
        await queryInterface.removeColumn(table, col);
      }
    }
  },
};
