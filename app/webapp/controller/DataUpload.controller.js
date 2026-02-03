sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/m/MessageToast"
], function (Controller, MessageToast) {
    "use strict";

    return Controller.extend("ui5.scp.controller.DataUpload", {

        onInit: function () {
            this._selectedFile = null;
        },

        onFileChange: function (oEvent) {
            this._selectedFile = oEvent.getParameter("files")?.[0] || null;

            const sText = this._selectedFile
                ? "Selected file: " + this._selectedFile.name
                : "No file selected.";

            this.byId("uploadStatusText").setText(sText);
        },

        onUploadPress: function () {
            const file = this._selectedFile;

            if (!file) {
                MessageToast.show("Please select a CSV file first.");
                return;
            }

            this.byId("uploadStatusText").setText("Uploading CSV...");

            const reader = new FileReader();

            reader.onload = async (e) => {
                try {
                    const bytes = new Uint8Array(e.target.result);
                    let binary = "";
                    for (let i = 0; i < bytes.length; i++) {
                        binary += String.fromCharCode(bytes[i]);
                    }
                    const base64 = btoa(binary);

                    const payload = {
                        filename: file.name,
                        mimeType: file.type || "text/csv",
                        contentBase64: base64
                    };

                    const response = await fetch(
                        "/odata/v4/prediction/uploadSalesCsv",
                        {
                            method: "POST",
                            headers: {
                                "Content-Type": "application/json"
                            },
                            body: JSON.stringify(payload)
                        }
                    );

                    if (!response.ok) {
                        const errorText = await response.text();
                        this.byId("uploadStatusText").setText("Upload failed.");
                        MessageToast.show(errorText);
                        return;
                    }

                    const result = await response.json();

                    this.byId("uploadStatusText").setText(
                        "Upload successful. Products updated: " +
                        result.upserted_products +
                        ", Daily sales updated: " +
                        result.updated_daily_sales
                    );

                    MessageToast.show("CSV uploaded successfully.");
                    this._selectedFile = null;

                } catch (err) {
                    this.byId("uploadStatusText").setText("Upload failed.");
                    MessageToast.show("Upload failed.");
                }
            };

            reader.readAsArrayBuffer(file);
        },

        onTrainPress: async function () {
            try {
                this.byId("trainingStatusText").setText("Training...");

                const response = await fetch("/odata/v4/prediction/trainModel", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    }
                });

                if (!response.ok) {
                    const txt = await response.text();
                    MessageToast.show("Training failed: " + txt);
                    this.byId("trainingStatusText").setText("Training failed.");
                    return;
                }

                const result = await response.json();
                const data = result.value || result;

                const mae = Number(data.mae ?? 0).toFixed(2);
                const acc = Number(data.accuracy ?? 0) * 100;

                MessageToast.show(
                    "Training succeeded. MAE: " + mae +
                    ", accuracy: " + acc.toFixed(1) + "%"
                );

                this.byId("trainingStatusText").setText("Training completed.");
                this.getOwnerComponent().getModel().refresh();

            } catch (e) {
                console.error(e);
                MessageToast.show("Training error: " + e.message);
                this.byId("trainingStatusText").setText("Training failed.");
            }
        }

    });
});
