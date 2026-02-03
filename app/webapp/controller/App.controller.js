sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/m/MessageBox"
], function (Controller, MessageBox) {
    "use strict";

    return Controller.extend("ui5.scp.controller.App", {

        onHelpPress: function () {
            MessageBox.show(
                "1. Dashboard: View statistics and metrics.\n\n" +
                "2. Data Upload: Import your CSV files.\n\n" +
                "3. Forecast & Recommendations: Train and get AI-driven stock recommendations.", {
                icon: MessageBox.Icon.INFORMATION,
                title: "Help - Supply Chain Prediction"
            });
        },
    });
});
