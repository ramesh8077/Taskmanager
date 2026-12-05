const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "EmployeePayrollProfile",
    {
      userId: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        allowNull: false,
        references: { model: "users", key: "id" },
      },
      uan: { type: DataTypes.STRING(20), allowNull: true },
      pfMemberId: { type: DataTypes.STRING(40), allowNull: true },
      esicIpNumber: { type: DataTypes.STRING(25), allowNull: true },
      pan: { type: DataTypes.STRING(16), allowNull: true },
      ptState: { type: DataTypes.STRING(32), allowNull: false, defaultValue: "MH" },
      basicSalary: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 15000.0 },
      daAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0.0 },
      hraAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 5000.0 },
      otherAllowances: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0.0 },
      pfApplicable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      pfCapAtCeiling: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      esicApplicable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      ptApplicable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      bankAccountNo: { type: DataTypes.STRING(40), allowNull: true },
      ifscCode: { type: DataTypes.STRING(20), allowNull: true },
      updatedById: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
    },
    {
      tableName: "employee_payroll_profiles",
      timestamps: true,
      underscored: true,
    }
  );
};
