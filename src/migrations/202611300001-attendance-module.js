const { DataTypes, QueryTypes } = require("sequelize");

const ATTENDANCE_PERMISSIONS = [
  ["attendance:view:own", "View own attendance dashboard, calendar, records, and stats."],
  ["attendance:mark:own", "Check in/out and submit own attendance correction requests."],
  ["leave:apply:own", "View own leave balance and submit leave applications."],
  ["attendance:view:team", "View team attendance records and summaries."],
  ["attendance:view:any", "View workspace-wide attendance records and reports."],
  ["attendance:manage:any", "Manually update or override attendance records."],
  ["attendance:approve", "Approve or reject attendance correction requests."],
  ["leave:approve", "Approve or reject leave applications."],
  ["attendance:settings:manage", "Manage office timings, grace period, and leave quotas."],
];

const ROLE_GRANTS = {
  SUPER_ADMIN: ATTENDANCE_PERMISSIONS.map(([name]) => name),
  ADMIN: [
    "attendance:view:own",
    "attendance:mark:own",
    "leave:apply:own",
    "attendance:view:team",
    "attendance:approve",
    "leave:approve",
  ],
  MANAGER: [
    "attendance:view:own",
    "attendance:mark:own",
    "leave:apply:own",
    "attendance:view:team",
    "attendance:approve",
    "leave:approve",
  ],
  EMPLOYEE: [
    "attendance:view:own",
    "attendance:mark:own",
    "leave:apply:own",
  ],
};

async function existingTableSet(queryInterface) {
  return new Set(
    (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName
    )
  );
}

module.exports = {
  async up(queryInterface) {
    let existing = await existingTableSet(queryInterface);

    if (!existing.has("attendance_settings")) {
      await queryInterface.createTable("attendance_settings", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        office_start_time: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "09:30" },
        office_end_time: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "17:30" },
        late_grace_minutes: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 15 },
        daily_hours_cap: { type: DataTypes.DECIMAL(4, 2), allowNull: false, defaultValue: 8.0 },
        timezone: { type: DataTypes.STRING(64), allowNull: false, defaultValue: "Asia/Kolkata" },
        working_days: { type: DataTypes.STRING(32), allowNull: false, defaultValue: "1,2,3,4,5" },
        sick_leave_quota: { type: DataTypes.DECIMAL(5, 1), allowNull: false, defaultValue: 10.0 },
        casual_leave_quota: { type: DataTypes.DECIMAL(5, 1), allowNull: false, defaultValue: 15.0 },
        earned_leave_quota: { type: DataTypes.DECIMAL(5, 1), allowNull: false, defaultValue: 20.0 },
        updated_by_id: {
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

    const [settingCountRows] = await queryInterface.sequelize.query(
      "SELECT COUNT(*) AS `count` FROM `attendance_settings`",
      { type: QueryTypes.SELECT }
    );
    if (Number(settingCountRows?.count || 0) === 0) {
      await queryInterface.sequelize.query(
        "INSERT INTO `attendance_settings` " +
          "(`office_start_time`, `office_end_time`, `late_grace_minutes`, `daily_hours_cap`, `timezone`, `working_days`, `sick_leave_quota`, `casual_leave_quota`, `earned_leave_quota`, `created_at`, `updated_at`) " +
          "VALUES ('09:30', '17:30', 15, 8.00, 'Asia/Kolkata', '1,2,3,4,5', 10.0, 15.0, 20.0, NOW(), NOW())",
        { type: QueryTypes.INSERT }
      );
    }

    existing = await existingTableSet(queryInterface);
    if (!existing.has("attendance_preferences")) {
      await queryInterface.createTable("attendance_preferences", {
        user_id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          allowNull: false,
          references: { model: "users", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        auto_check_in: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      });
    }

    existing = await existingTableSet(queryInterface);
    if (!existing.has("attendance_records")) {
      await queryInterface.createTable("attendance_records", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        user_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: "users", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        attendance_date: { type: DataTypes.DATEONLY, allowNull: false },
        status: {
          type: DataTypes.ENUM("PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "LATE"),
          allowNull: false,
          defaultValue: "PRESENT",
        },
        first_check_in_at: { type: DataTypes.DATE, allowNull: true },
        last_check_out_at: { type: DataTypes.DATE, allowNull: true },
        total_minutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
        notes: { type: DataTypes.TEXT, allowNull: true },
        updated_by_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "users", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      });
      await queryInterface.addIndex("attendance_records", ["user_id", "attendance_date"], {
        unique: true,
        name: "attendance_records_user_date_uidx",
      });
      await queryInterface.addIndex("attendance_records", ["attendance_date", "status"], {
        name: "attendance_records_date_status_idx",
      });
    }

    existing = await existingTableSet(queryInterface);
    if (!existing.has("attendance_sessions")) {
      await queryInterface.createTable("attendance_sessions", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        attendance_record_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: "attendance_records", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        user_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: "users", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        check_in_at: { type: DataTypes.DATE, allowNull: false },
        check_out_at: { type: DataTypes.DATE, allowNull: true },
        duration_minutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
        source: {
          type: DataTypes.ENUM("MANUAL", "AUTO", "CORRECTION"),
          allowNull: false,
          defaultValue: "MANUAL",
        },
        notes: { type: DataTypes.STRING(500), allowNull: true },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      });
      await queryInterface.addIndex("attendance_sessions", ["attendance_record_id"], {
        name: "attendance_sessions_record_idx",
      });
      await queryInterface.addIndex("attendance_sessions", ["user_id", "check_out_at"], {
        name: "attendance_sessions_user_open_idx",
      });
    }

    existing = await existingTableSet(queryInterface);
    if (!existing.has("attendance_requests")) {
      await queryInterface.createTable("attendance_requests", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        user_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: "users", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        attendance_date: { type: DataTypes.DATEONLY, allowNull: false },
        session_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "attendance_sessions", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        correction_type: {
          type: DataTypes.ENUM("MISSED_CHECK_IN", "MISSED_CHECK_OUT", "CORRECT_SESSION"),
          allowNull: false,
        },
        requested_check_in: { type: DataTypes.STRING(8), allowNull: true },
        requested_check_out: { type: DataTypes.STRING(8), allowNull: true },
        reason: { type: DataTypes.TEXT, allowNull: false },
        status: {
          type: DataTypes.ENUM("PENDING", "APPROVED", "REJECTED"),
          allowNull: false,
          defaultValue: "PENDING",
        },
        reviewed_by_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "users", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        review_note: { type: DataTypes.TEXT, allowNull: true },
        reviewed_at: { type: DataTypes.DATE, allowNull: true },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      });
      await queryInterface.addIndex("attendance_requests", ["user_id", "status"], {
        name: "attendance_requests_user_status_idx",
      });
      await queryInterface.addIndex("attendance_requests", ["status", "created_at"], {
        name: "attendance_requests_status_created_idx",
      });
    }

    existing = await existingTableSet(queryInterface);
    if (!existing.has("leave_requests")) {
      await queryInterface.createTable("leave_requests", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        user_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: "users", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        leave_type: {
          type: DataTypes.ENUM("SICK", "CASUAL", "EARNED", "PERSONAL", "OTHER"),
          allowNull: false,
        },
        duration_type: {
          type: DataTypes.ENUM("FULL_DAY", "HALF_DAY"),
          allowNull: false,
          defaultValue: "FULL_DAY",
        },
        start_date: { type: DataTypes.DATEONLY, allowNull: false },
        end_date: { type: DataTypes.DATEONLY, allowNull: false },
        total_days: { type: DataTypes.DECIMAL(4, 1), allowNull: false },
        reason: { type: DataTypes.TEXT, allowNull: false },
        status: {
          type: DataTypes.ENUM("PENDING", "APPROVED", "REJECTED", "CANCELLED"),
          allowNull: false,
          defaultValue: "PENDING",
        },
        reviewed_by_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "users", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        review_note: { type: DataTypes.TEXT, allowNull: true },
        reviewed_at: { type: DataTypes.DATE, allowNull: true },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      });
      await queryInterface.addIndex("leave_requests", ["user_id", "status"], {
        name: "leave_requests_user_status_idx",
      });
      await queryInterface.addIndex("leave_requests", ["start_date", "end_date"], {
        name: "leave_requests_date_range_idx",
      });
    }

    for (const [name, description] of ATTENDANCE_PERMISSIONS) {
      await queryInterface.sequelize.query(
        "INSERT IGNORE INTO `permissions` (`name`, `description`, `created_at`, `updated_at`) VALUES (?, ?, NOW(), NOW())",
        { replacements: [name, description], type: QueryTypes.INSERT }
      );
    }

    for (const [roleName, permissionNames] of Object.entries(ROLE_GRANTS)) {
      if (!permissionNames.length) continue;
      await queryInterface.sequelize.query(
        "INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`) " +
          "SELECT `roles`.`id`, `permissions`.`id` FROM `roles` CROSS JOIN `permissions` " +
          "WHERE `roles`.`name` = ? AND `permissions`.`name` IN (?)",
        { replacements: [roleName, permissionNames], type: QueryTypes.INSERT }
      );
    }
  },

  async down(queryInterface) {
    const names = ATTENDANCE_PERMISSIONS.map(([name]) => name);
    await queryInterface.sequelize.query(
      "DELETE `role_permissions` FROM `role_permissions` " +
        "INNER JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id` " +
        "WHERE `permissions`.`name` IN (?)",
      { replacements: [names], type: QueryTypes.DELETE }
    );
    await queryInterface.sequelize.query(
      "DELETE FROM `permissions` WHERE `name` IN (?)",
      { replacements: [names], type: QueryTypes.DELETE }
    );
    await queryInterface.dropTable("leave_requests");
    await queryInterface.dropTable("attendance_requests");
    await queryInterface.dropTable("attendance_sessions");
    await queryInterface.dropTable("attendance_records");
    await queryInterface.dropTable("attendance_preferences");
    await queryInterface.dropTable("attendance_settings");
  },
};
