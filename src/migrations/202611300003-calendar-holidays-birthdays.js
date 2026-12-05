const { DataTypes, QueryTypes } = require("sequelize");

const FESTIVAL_HOLIDAYS = [
  ["2026-01-26", "Republic Day", "PUBLIC"],
  ["2026-02-15", "Maha Shivaratri", "FESTIVAL"],
  ["2026-03-04", "Holi", "FESTIVAL"],
  ["2026-04-03", "Good Friday", "FESTIVAL"],
  ["2026-08-15", "Independence Day", "PUBLIC"],
  ["2026-08-28", "Raksha Bandhan", "FESTIVAL"],
  ["2026-09-04", "Janmashtami", "FESTIVAL"],
  ["2026-09-14", "Ganesh Chaturthi", "FESTIVAL"],
  ["2026-10-02", "Gandhi Jayanti", "PUBLIC"],
  ["2026-10-20", "Dussehra", "FESTIVAL"],
  ["2026-11-08", "Diwali", "FESTIVAL"],
  ["2026-11-24", "Guru Nanak Jayanti", "FESTIVAL"],
  ["2026-12-25", "Christmas Day", "FESTIVAL"],
  ["2027-01-26", "Republic Day", "PUBLIC"],
  ["2027-03-22", "Holi", "FESTIVAL"],
  ["2027-08-15", "Independence Day", "PUBLIC"],
  ["2027-10-02", "Gandhi Jayanti", "PUBLIC"],
  ["2027-10-29", "Diwali", "FESTIVAL"],
  ["2027-12-25", "Christmas Day", "FESTIVAL"],
];

async function ensureColumn(queryInterface, table, name, definition) {
  const columns = await queryInterface.describeTable(table);
  if (!columns[name]) {
    await queryInterface.addColumn(table, name, definition);
  }
}

module.exports = {
  async up(queryInterface) {
    await ensureColumn(queryInterface, "attendance_settings", "second_fourth_saturday_off", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "birthday_holiday_enabled", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    await ensureColumn(queryInterface, "attendance_preferences", "date_of_birth", {
      type: DataTypes.DATEONLY,
      allowNull: true,
    });

    await queryInterface.changeColumn("attendance_holidays", "holiday_type", {
      type: DataTypes.ENUM("PUBLIC", "COMPANY", "FESTIVAL"),
      allowNull: false,
      defaultValue: "PUBLIC",
    });

    for (const [holidayDate, name, holidayType] of FESTIVAL_HOLIDAYS) {
      await queryInterface.sequelize.query(
        "INSERT IGNORE INTO `attendance_holidays` (`holiday_date`, `name`, `holiday_type`, `is_optional`, `created_at`, `updated_at`) VALUES (?, ?, ?, 0, NOW(), NOW())",
        { replacements: [holidayDate, name, holidayType], type: QueryTypes.INSERT }
      );
    }
  },

  async down(queryInterface) {
    const dates = FESTIVAL_HOLIDAYS.map(([date]) => date);
    await queryInterface.sequelize.query(
      "DELETE FROM `attendance_holidays` WHERE `holiday_date` IN (?) AND `created_by_id` IS NULL",
      { replacements: [dates], type: QueryTypes.DELETE }
    );
  },
};
