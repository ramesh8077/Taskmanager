const { DataTypes, QueryTypes } = require("sequelize");

const NEW_PERMISSIONS = [
  ["payroll:view:own", "View own shift allowances and salary/statutory summary."],
  ["payroll:manage", "Manage employee statutory payroll profiles (UAN, ESIC, PT, salary)."],
  ["payroll:export", "Generate and export monthly muster roll, EPFO ECR, ESIC, and PT challans."],
  ["geofence:manage", "Configure geo-fence office and client site boundaries."],
  ["digest:manage", "Configure and trigger daily HR digests and automated alert channels."],
  ["timesheet:log:own", "Log and submit own project/client timesheet entries."],
  ["timesheet:view:own", "View own project/client timesheet entries."],
  ["timesheet:view:team", "View team project/client timesheet entries and utilization."],
  ["timesheet:view:any", "View workspace-wide timesheets, client billing, and productivity reports."],
  ["timesheet:approve", "Approve or reject submitted team timesheet entries."],
];

const ROLE_GRANTS = {
  SUPER_ADMIN: NEW_PERMISSIONS.map(([name]) => name),
  ADMIN: [
    "payroll:view:own",
    "payroll:manage",
    "payroll:export",
    "geofence:manage",
    "digest:manage",
    "timesheet:log:own",
    "timesheet:view:own",
    "timesheet:view:team",
    "timesheet:approve",
  ],
  MANAGER: [
    "payroll:view:own",
    "payroll:manage",
    "payroll:export",
    "geofence:manage",
    "digest:manage",
    "timesheet:log:own",
    "timesheet:view:own",
    "timesheet:view:team",
    "timesheet:view:any",
    "timesheet:approve",
  ],
  EMPLOYEE: [
    "payroll:view:own",
    "timesheet:log:own",
    "timesheet:view:own",
  ],
};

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
    // 1. attendance_settings extensions
    await ensureColumn(queryInterface, "attendance_settings", "geo_fencing_enabled", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_settings", "geo_fence_enforcement", {
      type: DataTypes.ENUM("FLAG", "BLOCK"),
      allowNull: false,
      defaultValue: "FLAG",
    });
    await ensureColumn(queryInterface, "attendance_settings", "office_latitude", {
      type: DataTypes.DECIMAL(10, 7),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "office_longitude", {
      type: DataTypes.DECIMAL(10, 7),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "office_radius_meters", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      defaultValue: 200,
    });
    await ensureColumn(queryInterface, "attendance_settings", "ip_restriction_enabled", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_settings", "ip_restriction_mode", {
      type: DataTypes.ENUM("FLAG", "BLOCK"),
      allowNull: false,
      defaultValue: "FLAG",
    });
    await ensureColumn(queryInterface, "attendance_settings", "allowed_wifi_ssids", {
      type: DataTypes.STRING(500),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "selfie_required_on_check_in", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_settings", "selfie_required_mode", {
      type: DataTypes.ENUM("ALL", "WFO_ONLY", "FIELD_ONLY", "OUTSIDE_FENCE"),
      allowNull: false,
      defaultValue: "ALL",
    });
    await ensureColumn(queryInterface, "attendance_settings", "face_verification_enabled", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_settings", "hr_digest_enabled", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "hr_digest_time", {
      type: DataTypes.STRING(5),
      allowNull: false,
      defaultValue: "10:30",
    });
    await ensureColumn(queryInterface, "attendance_settings", "hr_digest_emails", {
      type: DataTypes.STRING(1000),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "hr_digest_whatsapp_numbers", {
      type: DataTypes.STRING(1000),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "email_notifications_enabled", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    await ensureColumn(queryInterface, "attendance_settings", "whatsapp_notifications_enabled", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_settings", "pf_wage_ceiling", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 15000.0,
    });
    await ensureColumn(queryInterface, "attendance_settings", "esic_wage_ceiling", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 21000.0,
    });
    await ensureColumn(queryInterface, "attendance_settings", "default_pt_state", {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: "MH",
    });

    // 2. attendance_shifts extensions (Shift Allowance & Night-Shift Matrix)
    await ensureColumn(queryInterface, "attendance_shifts", "shift_type", {
      type: DataTypes.ENUM("DAY", "EVENING", "NIGHT", "ROTATIONAL", "HAZARDOUS", "FIELD"),
      allowNull: false,
      defaultValue: "DAY",
    });
    await ensureColumn(queryInterface, "attendance_shifts", "is_night_shift", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_shifts", "is_hazardous", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_shifts", "night_allowance_per_day", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    });
    await ensureColumn(queryInterface, "attendance_shifts", "field_allowance_per_day", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    });
    await ensureColumn(queryInterface, "attendance_shifts", "hazardous_allowance_per_day", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    });
    await ensureColumn(queryInterface, "attendance_shifts", "overtime_multiplier", {
      type: DataTypes.DECIMAL(4, 2),
      allowNull: false,
      defaultValue: 1.5,
    });
    await ensureColumn(queryInterface, "attendance_shifts", "min_hours_for_allowance", {
      type: DataTypes.DECIMAL(4, 2),
      allowNull: false,
      defaultValue: 4.0,
    });

    // 3. attendance_preferences extensions
    await ensureColumn(queryInterface, "attendance_preferences", "whatsapp_number", {
      type: DataTypes.STRING(32),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_preferences", "notify_in_app", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    await ensureColumn(queryInterface, "attendance_preferences", "notify_email", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    await ensureColumn(queryInterface, "attendance_preferences", "notify_whatsapp", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_preferences", "face_profile_photo", {
      type: DataTypes.TEXT("long"),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_preferences", "face_enrolled_at", {
      type: DataTypes.DATE,
      allowNull: true,
    });

    // 4. attendance_records extensions
    await ensureColumn(queryInterface, "attendance_records", "shift_id", {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "attendance_shifts", key: "id" },
      onDelete: "SET NULL",
      onUpdate: "CASCADE",
    });
    await ensureColumn(queryInterface, "attendance_records", "check_in_lat", {
      type: DataTypes.DECIMAL(10, 7),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_records", "check_in_lng", {
      type: DataTypes.DECIMAL(10, 7),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_records", "check_out_lat", {
      type: DataTypes.DECIMAL(10, 7),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_records", "check_out_lng", {
      type: DataTypes.DECIMAL(10, 7),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_records", "gps_distance_meters", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_records", "geo_verified", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_records", "geo_status", {
      type: DataTypes.ENUM("VERIFIED", "OUTSIDE_FENCE", "NO_GPS", "NOT_REQUIRED"),
      allowNull: false,
      defaultValue: "NOT_REQUIRED",
    });
    await ensureColumn(queryInterface, "attendance_records", "matched_site_name", {
      type: DataTypes.STRING(120),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_records", "wifi_ssid", {
      type: DataTypes.STRING(120),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_records", "selfie_verified", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_records", "face_verification_status", {
      type: DataTypes.ENUM("VERIFIED", "PENDING_REVIEW", "FLAGGED", "NOT_REQUIRED"),
      allowNull: false,
      defaultValue: "NOT_REQUIRED",
    });
    await ensureColumn(queryInterface, "attendance_records", "night_allowance_amount", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    });
    await ensureColumn(queryInterface, "attendance_records", "field_allowance_amount", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    });
    await ensureColumn(queryInterface, "attendance_records", "hazardous_allowance_amount", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    });
    await ensureColumn(queryInterface, "attendance_records", "total_allowance_amount", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    });

    // 5. attendance_sessions extensions
    await ensureColumn(queryInterface, "attendance_sessions", "latitude", {
      type: DataTypes.DECIMAL(10, 7),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "longitude", {
      type: DataTypes.DECIMAL(10, 7),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "gps_accuracy_meters", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "gps_distance_meters", {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "geo_verified", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "geo_status", {
      type: DataTypes.ENUM("VERIFIED", "OUTSIDE_FENCE", "NO_GPS", "NOT_REQUIRED"),
      allowNull: false,
      defaultValue: "NOT_REQUIRED",
    });
    await ensureColumn(queryInterface, "attendance_sessions", "matched_site_name", {
      type: DataTypes.STRING(120),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "wifi_ssid", {
      type: DataTypes.STRING(120),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "ip_verified", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "has_selfie", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "selfie_data", {
      type: DataTypes.TEXT("long"),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "attendance_sessions", "face_verification_status", {
      type: DataTypes.ENUM("VERIFIED", "PENDING_REVIEW", "FLAGGED", "NOT_REQUIRED"),
      allowNull: false,
      defaultValue: "NOT_REQUIRED",
    });
    await ensureColumn(queryInterface, "attendance_sessions", "face_match_score", {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
    });

    // 6. projects extensions for client/billing
    await ensureColumn(queryInterface, "projects", "client_name", {
      type: DataTypes.STRING(150),
      allowNull: true,
    });
    await ensureColumn(queryInterface, "projects", "is_billable", {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    await ensureColumn(queryInterface, "projects", "default_hourly_rate", {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    });

    // 7. geo_fence_locations
    let existing = await existingTableSet(queryInterface);
    if (!existing.has("geo_fence_locations")) {
      await queryInterface.createTable("geo_fence_locations", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        name: { type: DataTypes.STRING(120), allowNull: false },
        location_type: {
          type: DataTypes.ENUM("OFFICE", "CLIENT_SITE", "FIELD_SITE"),
          allowNull: false,
          defaultValue: "OFFICE",
        },
        latitude: { type: DataTypes.DECIMAL(10, 7), allowNull: false },
        longitude: { type: DataTypes.DECIMAL(10, 7), allowNull: false },
        radius_meters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 200 },
        address: { type: DataTypes.STRING(300), allowNull: true },
        assigned_department: { type: DataTypes.STRING(100), allowNull: true },
        is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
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

    // 8. employee_payroll_profiles
    existing = await existingTableSet(queryInterface);
    if (!existing.has("employee_payroll_profiles")) {
      await queryInterface.createTable("employee_payroll_profiles", {
        user_id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          allowNull: false,
          references: { model: "users", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        uan: { type: DataTypes.STRING(20), allowNull: true },
        pf_member_id: { type: DataTypes.STRING(40), allowNull: true },
        esic_ip_number: { type: DataTypes.STRING(25), allowNull: true },
        pan: { type: DataTypes.STRING(16), allowNull: true },
        pt_state: { type: DataTypes.STRING(32), allowNull: false, defaultValue: "MH" },
        basic_salary: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 15000.0 },
        da_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0.0 },
        hra_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 5000.0 },
        other_allowances: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0.0 },
        pf_applicable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        pf_cap_at_ceiling: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        esic_applicable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        pt_applicable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        bank_account_no: { type: DataTypes.STRING(40), allowNull: true },
        ifsc_code: { type: DataTypes.STRING(20), allowNull: true },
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

    // 9. timesheet_entries
    existing = await existingTableSet(queryInterface);
    if (!existing.has("timesheet_entries")) {
      await queryInterface.createTable("timesheet_entries", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        user_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: "users", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        work_date: { type: DataTypes.DATEONLY, allowNull: false },
        attendance_record_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "attendance_records", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        project_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "projects", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        task_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "tasks", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        client_name: { type: DataTypes.STRING(150), allowNull: true },
        work_description: { type: DataTypes.TEXT, allowNull: false },
        minutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 60 },
        hours: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 1.0 },
        is_billable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        hourly_rate: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0.0 },
        billable_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0.0 },
        status: {
          type: DataTypes.ENUM("DRAFT", "SUBMITTED", "APPROVED", "REJECTED"),
          allowNull: false,
          defaultValue: "SUBMITTED",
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
      await queryInterface.addIndex("timesheet_entries", ["user_id", "work_date"], {
        name: "timesheet_entries_user_date_idx",
      });
      await queryInterface.addIndex("timesheet_entries", ["project_id", "work_date"], {
        name: "timesheet_entries_project_date_idx",
      });
      await queryInterface.addIndex("timesheet_entries", ["status", "work_date"], {
        name: "timesheet_entries_status_date_idx",
      });
    }

    // 10. notification_logs
    existing = await existingTableSet(queryInterface);
    if (!existing.has("notification_logs")) {
      await queryInterface.createTable("notification_logs", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        user_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          references: { model: "users", key: "id" },
          onDelete: "SET NULL",
          onUpdate: "CASCADE",
        },
        channel: {
          type: DataTypes.ENUM("IN_APP", "EMAIL", "WHATSAPP"),
          allowNull: false,
        },
        event_type: { type: DataTypes.STRING(60), allowNull: false },
        recipient: { type: DataTypes.STRING(191), allowNull: false },
        subject: { type: DataTypes.STRING(255), allowNull: true },
        message: { type: DataTypes.TEXT, allowNull: false },
        status: {
          type: DataTypes.ENUM("SENT", "SIMULATED", "FAILED", "SKIPPED"),
          allowNull: false,
          defaultValue: "SENT",
        },
        error_message: { type: DataTypes.STRING(500), allowNull: true },
        dedupe_key: { type: DataTypes.STRING(191), allowNull: true },
        metadata: { type: DataTypes.TEXT, allowNull: true },
        created_at: { type: DataTypes.DATE, allowNull: false },
        updated_at: { type: DataTypes.DATE, allowNull: false },
      });
      await queryInterface.addIndex("notification_logs", ["channel", "created_at"], {
        name: "notification_logs_channel_created_idx",
      });
      await queryInterface.addIndex("notification_logs", ["dedupe_key"], {
        name: "notification_logs_dedupe_idx",
      });
    }

    // 11. Seed new permissions into RBAC tables
    for (const [name, description] of NEW_PERMISSIONS) {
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
    const names = NEW_PERMISSIONS.map(([name]) => name);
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
    await queryInterface.dropTable("notification_logs");
    await queryInterface.dropTable("timesheet_entries");
    await queryInterface.dropTable("employee_payroll_profiles");
    await queryInterface.dropTable("geo_fence_locations");
  },
};
