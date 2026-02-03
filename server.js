const cds = require("@sap/cds");
const express = require("express");

cds.on("bootstrap", (app) => {
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ extended: true, limit: "50mb" }));
});

module.exports = cds.server;
