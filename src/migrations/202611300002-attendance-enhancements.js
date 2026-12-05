const { DataTypes } = require("sequelize");

async function existingTableSet(queryInterface) {
  return new Set(
    (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName
    )
  );
}

async function ensureColumn(queryInterface, table, name, definition) {
  const columns = await queryInterface.describeTable(table);
  if (!columns[name]) {
    const { references, onDelete, onUpdate, ...columnDefinition } = definition;
    await queryInterface.addColumn(table, name, columnDefinition);
  }
  const { references, onDelete, onUpdate } = definition;
  if (!references) return;

  const foreignKeys = await queryInterface.getForeignKeyReferencesForTable(table);
  const exists = foreignKeys.some(
    (fk) =>
      fk.columnName === name &&
      fk.referencedTableName === references.model &&
      fk.referencedColumnName === references.key
  );
  if (!exists) {
    await queryInterface.addConstraint(table, {
      fields: [name],
      type: "foreign key",
      name: `${table}_${name}_fk`,
      references: { table: references.model, field: references.key },
      onDelete,
      onUpdate,
    });
  }
}

module.exports = {
  async up(queryInterface) {
    let existing = await existingTableSet(queryInterface);

    if (!existing.has("attendance_shifts")) {
      await queryInterface.createTable("attendance_shifts", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        name: { type: DataTypes.STRING(80), allowNull: false },
        department: { type: DataTypes.STRING(100), allowNull: true },
        start_time: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "09:30" },
        end_time: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "17:30" },
        late_grace_minutes: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 15 },
        daily_hours_cap: { type: DataTypes.DECIMAL(4, 2), allowNull: false, defaultValue: 8.0 },
        is_default: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        created_by_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "users", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      });
      await queryInterface.addIndex("attendance_shifts", ["department"], {
        name: "attendance_shifts_department_idx",
      });
    }

    existing = await existingTableSet(queryInterface);
    if (!existing.has("attendance_holidays")) {
      await queryInterface.createTable("attendance_holidays", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        holiday_date: { type: DataTypes.DATEONLY, allowNull: false, unique: true },
        name: { type: DataTypes.STRING(120), allowNull: false },
        holiday_type: {
          type: DataTypes.ENUM("PUBLIC", "COMPANY"),
          allowNull: false,
          defaultValue: "PUBLIC",
        },
        is_optional: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        created_by_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "users", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      });
    }

    await ensureColumn(queryInterface, "attendance_settings", "late_to_half_day_threshold", {
      type: DataTypes.SMALLINT.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
    });
    await ensureColumn(queryInterface, "attendance_settings", "allowed_office_ips", {
      type: DataTypes.STRING(500),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "missed_checkout_reminder_minutes", {
      type: DataTypes.SMALLINT.UNSIGNED,
      allowNull: false,
      defaultValue: 60,
    });

    await ensureColumn(queryInterface, "attendance_preferences", "shift_id", {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "attendance_shifts", key: "id" },
      onDelete: "SET NULL",
      onUpdate: "CASCADE",
    });
    await ensureColumn(queryInterface, "attendance_preferences", "preferred_work_mode", {
      type: DataTypes.ENUM("WFO", "WFH", "FIELD"),
      allowNull: false,
      defaultValue: "WFO",
    });

    await ensureColumn(queryInterface, "attendance_records", "work_mode", {
      type: DataTypes.ENUM("WFO", "WFH", "FIELD"),
      allowNull: false,
      defaultValue: "WFO",
    });
    await ensureColumn(queryInterface, "attendance_records", "break_minutes", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
    });
    await ensureColumn(queryInterface, "attendance_records", "overtime_minutes", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
    });
    await ensureColumn(queryInterface, "attendance_records", "deficit_minutes", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
    });
    await ensureColumn(queryInterface, "attendance_records", "is_early_out", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_records", "is_comp_off_eligible", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_records", "check_in_ip", {
      type: DataTypes.STRING(64),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_records", "location_label", {
      type: DataTypes.STRING(120),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_records", "ip_verified", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });

    await ensureColumn(queryInterface, "attendance_sessions", "session_type", {
      type: DataTypes.ENUM("WORK", "BREAK"),
      allowNull: false,
      defaultValue: "WORK",
    });
    await ensureColumn(queryInterface, "attendance_sessions", "break_label", {
      type: DataTypes.ENUM("LUNCH", "SHORT", "OTHER"),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "work_mode", {
      type: DataTypes.ENUM("WFO", "WFH", "FIELD"),
      allowNull: false,
      defaultValue: "WFO",
    });
    await ensureColumn(queryInterface, "attendance_sessions", "check_in_ip", {
      type: DataTypes.STRING(64),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "location_label", {
      type: DataTypes.STRING(120),
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("attendance_holidays");
    await queryInterface.dropTable("attendance_shifts");
  },
};
