const { DataTypes } = require("sequelize");

module.exports = (sequelize) => {
  return sequelize.define(
    "GeoFenceLocation",
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      name: { type: DataTypes.STRING(120), allowNull: false },
      locationType: {
        type: DataTypes.ENUM("OFFICE", "CLIENT_SITE", "FIELD_SITE"),
        allowNull: false,
        defaultValue: "OFFICE",
      },
      latitude: { type: DataTypes.DECIMAL(10, 7), allowNull: false },
      longitude: { type: DataTypes.DECIMAL(10, 7), allowNull: false },
      radiusMeters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 200 },
      address: { type: DataTypes.STRING(300), allowNull: true },
      assignedDepartment: { type: DataTypes.STRING(100), allowNull: true },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      createdById: { type: DataTypes.INTEGER, allowNull: true, references: { model: "users", key: "id" } },
    },
    {
      tableName: "geo_fence_locations",
      timestamps: true,
      underscored: true,
    }
  );
};
