sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/ui/model/json/JSONModel",
  "sap/ui/model/Filter",
  "sap/ui/model/FilterOperator"
], function (Controller, JSONModel, Filter, FilterOperator) {
  "use strict";

  const getPidFromAssoc = (obj, assocName, keyName) => {
    const a = obj?.[assocName];
    const pid = a?.[keyName];
    return pid ?? null;
  };

  return Controller.extend("ui5.scp.controller.Recommendations", {
    onInit: function () {
      const oRec = new JSONModel({ busy: true, rows: [] });
      this.getView().setModel(oRec, "rec");

      this._loadRecommendations();
    },

    onRefresh: function () {
      this._loadRecommendations();
    },

    _loadRecommendations: async function () {
      const oRec = this.getView().getModel("rec");
      oRec.setProperty("/busy", true);

      try {
        const oOData = this.getOwnerComponent().getModel();
        if (!oOData) throw new Error("No OData model found.");

        // 1) Products
        const oProductsList = oOData.bindList("/Products", null, null, null, {
          $select: "product_id,product_name,category"
        });
        const aProdCtx = await oProductsList.requestContexts(0, 2000);
        const aProducts = aProdCtx.map(c => c.getObject());

        // 2) Latest stock per product (Daily_sales ordered desc by date)
        const oSalesList = oOData.bindList("/Daily_sales", null, null, null, {
          $select: "date,final_stock",
          $expand: "product($select=product_id)",
          $orderby: "date desc"
        });
        const aSalesCtx = await oSalesList.requestContexts(0, 20000);
        const aSales = aSalesCtx.map(c => c.getObject());

        const mStock = new Map(); // pid -> latest final_stock
        for (const s of aSales) {
          const pid = getPidFromAssoc(s, "product", "product_id");
          if (pid == null) continue;
          if (!mStock.has(pid)) mStock.set(pid, Number(s.final_stock ?? 0));
        }

        // 3) Latest predictions per product (order by last_trained desc)
        const oPredList = oOData.bindList("/Predictions", null, null, null, {
          $select: "prediction_id,predicted_future_demand_30d,should_restock",
          $expand: "product($select=product_id),training_run($select=last_trained)",
          $orderby: "training_run/last_trained desc,prediction_id desc"
        });
        const aPredCtx = await oPredList.requestContexts(0, 20000);
        const aPredictions = aPredCtx.map(c => c.getObject());

        const mForecast = new Map(); // pid -> { forecast30, shouldRestockBackend }
        for (const pr of aPredictions) {
          const pid = getPidFromAssoc(pr, "product", "product_id");
          if (pid == null) continue;

          if (!mForecast.has(pid)) {
            const forecast30 = Number(pr.predicted_future_demand_30d ?? 0);
            const shouldRestock = pr.should_restock === true ? "yes" : "no";
            mForecast.set(pid, { forecast30, shouldRestock });
          }
        }

        // 4) Build rows + consistent logic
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

          // recommended qty (round up)
          const recommendedQty = Math.max(0, Math.ceil(forecast30 - currentStock));

          const recommendationVisible = (shouldRestock === "yes" && recommendedQty > 0);
          const recommendationText = recommendationVisible
            ? `Recommendation: Restock Required. Current stock may not meet forecasted demand. Consider ordering ${recommendedQty} additional units.`
            : "";

          return {
            product_id: pid,
            name: p.product_name,
            category: p.category,
            currentStock,
            forecast30,
            delta,
            shouldRestock,
            risk,
            recommendedQty,
            recommendationVisible,
            recommendationText
          };
        });

        // Sort: restock first, then risk, then biggest shortage
        // const prio = (r) =>
        //   (r.shouldRestock === "yes" ? 1000 : 0) +
        //   (r.risk === "HIGH" ? 100 : r.risk === "MEDIUM" ? 10 : 0) +
        //   (r.delta < 0 ? Math.abs(r.delta) : 0);

        // aRows.sort((a, b) => prio(b) - prio(a));

        // Sortare doar după delta (crescător)
        aRows.sort((a, b) => Number(a.delta) - Number(b.delta));

        oRec.setProperty("/rows", aRows);
      } catch (e) {
        console.error("Failed to load recommendations", e);
        oRec.setProperty("/rows", []);
      } finally {
        oRec.setProperty("/busy", false);
      }
    },

    // -------- Search (filters GridContainer items) --------
    onLiveChange: function (oEvent) {
      this._pendingQuery = (oEvent.getParameter("newValue") || "").trim();
    },

    onSearch: function (oEvent) {
      const sQuery = (oEvent.getParameter("query") || "").trim();
      const oGrid = this.byId("recGrid");
      const oBinding = oGrid.getBinding("items");

      if (!sQuery) {
        oBinding.filter([]);
        return;
      }

      oBinding.filter(new Filter({
        filters: [
          new Filter("name", FilterOperator.Contains, sQuery),
          new Filter("category", FilterOperator.Contains, sQuery),
          new Filter("risk", FilterOperator.Contains, sQuery),
          new Filter("shouldRestock", FilterOperator.Contains, sQuery)
        ],
        and: false
      }));
    },

    // -------- Formatters --------
    fmtRiskState: function (sRisk) {
      if (sRisk === "HIGH") return "Error";
      if (sRisk === "MEDIUM") return "Warning";
      return "Success";
    },

    fmtDeltaState: function (nDelta) {
      const v = Number(nDelta ?? 0);
      if (v < 0) return "Error";
      if (v < 50) return "Warning";
      return "Success";
    },

    fmtRestockState: function (sVal) {
      return (sVal === "yes") ? "Error" : "Success";
    }
  });
});
