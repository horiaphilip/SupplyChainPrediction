sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/ui/model/json/JSONModel",
	"sap/ui/model/Filter",
	"sap/ui/model/FilterOperator",
	"sap/ui/model/Sorter"
], function (Controller, JSONModel, Filter, FilterOperator, Sorter) {
	"use strict";

	function getPidFromPrediction(p) 
	{
		return p?.product?.product_id ?? null;
	}

	return Controller.extend("ui5.scp.controller.Dashboard", {
		onInit: function () //se apeleaza cand se creeaza view ul
		{
			const oSummary = new JSONModel({ busy: true, rows: [] });
			
			this.getView().setModel(oSummary, "summary");
			
			this._loadSummary();
			this._loadModelOverview();

			console.log("init");
		},

		onRefresh: function () 
		{
			this._loadSummary();
			this._loadModelOverview();
		},


		_loadModelOverview: async function () 
		{
			const oView = this.getView();
			let oOverviewModel = oView.getModel("overview")
			if(!oOverviewModel) {
				oOverviewModel = new JSONModel({
					accuracy: "0%",
					mae: "0.0",
					dataset: "N/A",
					lastTrained: "N/A",
					mae_pct_of_mean: "N/A"
				});

				oView.setModel(oOverviewModel, "overview");
			}

			try {
				const oOData = this.getOwnerComponent().getModel();
				console.log("Debug: oOData Model is:", oOData);

				if(!oOData) {
					console.error("Debug: Model is undefined.");
					return;
				}

				// Get the dataset name from database
				const oDatasetsBinding = oOData.bindList(
					"/Datasets",
					null,
					[new Sorter("dataset_id", true)], // sorteaza descrescator dupa id-ul dataset-ului
					null,
					{
						$select: "filename",
						$$operationMode: "Server"
					}
				);
				oDatasetsBinding.requestContexts(0, 1).then(function (aContexts) {
					if (aContexts.length > 0) {
						const oObject = aContexts[0].getObject();

						console.log("[DEBUG] Datasets", oObject);

						const filename = oObject.filename || "N/A";
						oOverviewModel.setProperty("/dataset", filename);
					}
				}).catch(function (oError) {
					console.error("Error loading datasets", oError);
				});
				//////////////////////////////////////////

				
	
				// Get last training informations from database
				const oListBinding = oOData.bindList(
					"/Training_runs", 
					null, 
					[new Sorter("training_run_id", true)], // sorteaza descrescator dupa id
					null,
					{ 
						$select: "training_run_id,accuracy,mae,mae_pct_of_mean,last_trained",
						$$operationMode: "Server"
					}
				);
				
				oListBinding.requestContexts(0, 1).then(function (aContexts) {
					if(aContexts.length > 0) {
						const oObject = aContexts[0].getObject();
				
						const accuracy = oObject.accuracy + "%";
						const mae = oObject.mae;
						const mae_pct_of_mean = oObject.mae_pct_of_mean + "%";
						const lastRun = oObject.last_trained;

						oOverviewModel.setProperty("/accuracy", accuracy);
						oOverviewModel.setProperty("/mae", mae);
						oOverviewModel.setProperty("/lastTrained", lastRun);
						oOverviewModel.setProperty("/mae_pct_of_mean", mae_pct_of_mean);
					} else {
						console.log("No training runs found.");
					}
				}).catch(function (oError) {
					console.error("Error loading training runs", oError);
				});
				//////////////////////////////////////////////

			} catch (err) {
				console.error("Error at loading model overview", err);
			}
		},

		_loadSummary: async function () {
			const oSummary = this.getView().getModel("summary");
			oSummary.setProperty("/busy", true);

			try {
				const oOData = this.getOwnerComponent().getModel();
				if (!oOData) throw new Error("No OData model found.");

				// products array
				const oProductsList = oOData.bindList("/Products", null, null, null, {
					$select: "product_id,product_name,category"
				});
				const aProdCtx = await oProductsList.requestContexts(0, 1000);
				const aProducts = aProdCtx.map(c => c.getObject());

				// helper pt product_id din expand
				const getPidFromAssoc = (obj, assocName, keyName) => {
					const a = obj?.[assocName];
					const pid = a?.[keyName];
					return pid ?? null;
				};

				// pt current stock - final_stock din Daily_sales, sortat desc dupa date pt actualitate
				const oSalesList = oOData.bindList("/Daily_sales", null, null, null, {
					$select: "date,final_stock",
					$expand: "product($select=product_id)",
					$orderby: "date desc"
				});

				const aSalesCtx = await oSalesList.requestContexts(0, 10000);
				const aSales = aSalesCtx.map(c => c.getObject());

				const mStock = new Map(); // pid -> latest final_stock
				for (const s of aSales) {
					const pid = getPidFromAssoc(s, "product", "product_id");
					if (pid == null) continue;

					if (!mStock.has(pid)) {
						mStock.set(pid, Number(s.final_stock ?? 0));
					}
				}

				// pt forecast30 - predicted_future_demand_30d si should restock din Predictions
				const oPredList = oOData.bindList("/Predictions", null, null, null, {
					$select: "prediction_id,predicted_future_demand_30d,should_restock",
					$expand: "product($select=product_id),training_run($select=last_trained)",
					$orderby: "training_run/last_trained desc,prediction_id desc"
				});

				const aPredCtx = await oPredList.requestContexts(0, 10000);
				const aPredictions = aPredCtx.map(c => c.getObject());

				const mForecast = new Map(); // pid -> predicted_future_demand_30d, should restock
				for (const pr of aPredictions) {
					const pid = getPidFromAssoc(pr, "product", "product_id");
					if (pid == null) continue;

					if (!mForecast.has(pid)) {
						const forecast30 = Number(pr.predicted_future_demand_30d ?? 0);
						const shouldRestock = pr.should_restock === true ? "yes" : "no";
						mForecast.set(pid, { forecast30, shouldRestock });
					}
				}

				// rows pt tabel
				const aRows = aProducts.map(p => {
					const pid = p.product_id;
					const currentStock = Number(mStock.get(pid) ?? 0);
					const pred = mForecast.get(pid);
					const forecast30_raw = pred?.forecast30 ?? 0;
					const shouldRestock = pred?.shouldRestock ?? "no";

					const delta_raw = currentStock - forecast30_raw;
					const delta = Number(delta_raw.toFixed(2));
					const forecast30 = Number(forecast30_raw.toFixed(2));



					let risk = "LOW";
					if (delta < 0) risk = "HIGH";
					else if (delta < 30) risk = "MEDIUM";

					return {
						product_id: pid,
						name: p.product_name,
						category: p.category,
						currentStock,
						forecast30,
						delta,
						shouldRestock,
						risk
					};
				});

				oSummary.setProperty("/rows", aRows);
			} catch (e) {
				console.error("Failed to load summary", e);
				oSummary.setProperty("/rows", []);
			} finally {
				oSummary.setProperty("/busy", false);
			}
		},

        onLiveChange: function (oEvent) {
            this._pendingQuery = (oEvent.getParameter("newValue") || "").trim();
        },

        onSearch: function (oEvent) {
    
            const sQuery = (oEvent.getParameter("query") || "").trim();
            const oTable = this.byId("forecastTable");
            const oBinding = oTable.getBinding("items");

            if (!sQuery) {
                oBinding.filter([]);
                return;
            }

            oBinding.filter(new sap.ui.model.Filter({
                filters: [
                    new sap.ui.model.Filter("name", sap.ui.model.FilterOperator.Contains, sQuery),
                    new sap.ui.model.Filter("category", sap.ui.model.FilterOperator.Contains, sQuery)
                ],
                and: false
            }));
        },

		fmtRiskState: function (sRisk) {
			if (sRisk === "HIGH") return "Error";
			if (sRisk === "MEDIUM") return "Warning";
			return "Success";
		},

		formatDateTime: function (value) {
			if (!value) {
				return "-";
			}

			const d = new Date(value);
			if (isNaN(d)) {
				return value; // fallback if already formatted
			}

			const pad = (n) => String(n).padStart(2, "0");

			return (
				d.getFullYear() + "-" +
				pad(d.getMonth() + 1) + "-" +
				pad(d.getDate()) + ", " +
				pad(d.getHours()) + ":" +
				pad(d.getMinutes()) + ":" +
				pad(d.getSeconds())
			);
		}

    });
});

