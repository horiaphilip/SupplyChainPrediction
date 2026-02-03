const Papa = require("papaparse");
const axios = require("axios");
const FormData = require("form-data");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cds = require("@sap/cds");

const ql = cds.ql || cds;
const { SELECT, INSERT, UPDATE, DELETE } = ql;

function toISODate(dateStr) {
  const s = String(dateStr || "").trim();
  if (!s) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;

  const a = Number(m[1]);
  const b = Number(m[2]);
  const y = Number(m[3]);

  let month = a, day = b;
  if (a > 12) { day = a; month = b; }

  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${y}-${mm}-${dd}`;
}

module.exports = (srv) => {
  const { Products, Daily_sales, Datasets, Predictions, Training_runs } = srv.entities;

  srv.on("uploadSalesCsv", async (req) => {
    console.log("uploadSalesCsv called");

    const { filename, mimeType, contentBase64 } = req.data;
    if (!filename || !mimeType || !contentBase64) {
      req.error(400, "Missing one of: filename, mimeType, contentBase64");
    }

    await DELETE.from(Predictions);
    await DELETE.from(Daily_sales);
    await DELETE.from(Products);

    const buffer = Buffer.from(contentBase64, "base64");
    const csvText = buffer.toString("utf-8");

    const parsed = Papa.parse(csvText, { header: true, skipEmptyLines: true });
    if (parsed.errors?.length) {
      req.error(400, "CSV parse error: " + parsed.errors[0].message);
    }

    const latestByProduct = new Map();

    for (const r of parsed.data) {
      const pid = String(r.product_id || "").trim();
      const isoDate = toISODate(r.date);
      if (!pid || !isoDate) continue;

      const existing = latestByProduct.get(pid);
      if (!existing || isoDate > existing.isoDate) {
        latestByProduct.set(pid, { row: r, isoDate });
      }
    }

    if (latestByProduct.size === 0) {
      req.error(400, "No valid rows found in CSV. Check headers and date format.");
    }

    const productIds = [...latestByProduct.keys()];

    const existingProducts = await SELECT.from(Products)
      .columns("product_id")
      .where({ product_id: { in: productIds } });

    const existingSet = new Set(existingProducts.map(x => x.product_id));

    const toInsert = [];
    for (const [pid, obj] of latestByProduct.entries()) {
      const r = obj.row;
      const name = String(r.product_name || "").trim() || `Product ${pid}`;
      const category = String(r.category || "").trim() || "Unknown";

      if (!existingSet.has(pid)) {
        toInsert.push({ product_id: pid, product_name: name, category });
      } else {
        await UPDATE(Products).set({ product_name: name, category }).where({ product_id: pid });
      }
    }

    if (toInsert.length) await INSERT.into(Products).entries(toInsert);

    for (const pid of productIds) {
      await DELETE.from(Daily_sales).where({ product_product_id: pid });
    }

    const salesEntries = [];
    for (const [pid, obj] of latestByProduct.entries()) {
      const r = obj.row;
      salesEntries.push({
        product_product_id: pid,
        date: obj.isoDate,
        quantity_sold: Number(r.quantity_sold ?? 0),
        final_stock: Number(r.final_stock ?? 0),
        unit_price: Number(r.unit_price ?? 0),
        promotion: String(r.promotion ?? ""),
        sales_channel: String(r.sales_channel ?? "")
      });
    }

    await INSERT.into(Daily_sales).entries(salesEntries);

    const maxRow = await SELECT.one.from(Datasets).columns("max(dataset_id) as maxId");
    const nextId = (maxRow?.maxId ?? 0) + 1;

    await INSERT.into(Datasets).entries({
      dataset_id: nextId,
      filename,
      mimeType,
      content: buffer
    });

    //salvare fisier pe disc pt train
    const tmpTrainPath = path.join(os.tmpdir(), "latest_train_dataset.csv");
    try {
      fs.writeFileSync(tmpTrainPath, buffer);
      console.log("Saved latest train CSV at", tmpTrainPath);
    } catch (e) {
      console.error("Failed to write temp train CSV", e);
    }


    return {
      dataset_id: nextId,
      upserted_products: toInsert.length,
      updated_daily_sales: salesEntries.length
    };
  });

  
  //train
  srv.on("trainModel", async (req) => {
    console.log("trainModel called");

    const lastDataset = await SELECT.one
      .from(Datasets)
      .columns("dataset_id", "filename")
      .orderBy({ dataset_id: "desc" });

    if (!lastDataset) {
      return req.error(
        400,
        "Nu există niciun dataset încărcat. Încarcă un CSV mai întâi."
      );
    }

    // fisierul temporar creat la upload
    const tmpPath = path.join(os.tmpdir(), "latest_train_dataset.csv");
    if (!fs.existsSync(tmpPath)) {
      console.error("Temp train CSV not found:", tmpPath);
      return req.error(
        500,
        "Fișierul CSV pentru training nu a fost găsit. Fă din nou upload la CSV și apoi reîncearcă training-ul."
      );
    }

    
    console.log("Calling FastAPI /ai/train with file:", tmpPath);
    const form = new FormData();
    form.append("file", fs.createReadStream(tmpPath), lastDataset.filename || "dataset.csv");

    let trainResult;
    try {
      const apiRes = await axios.post("http://localhost:8000/ai/train", form, {
        headers: form.getHeaders(),
        timeout: 240000 //4 min
      });
      trainResult = apiRes.data; // { mae, mae_pct_of_mean, accuracy }
      console.log("FastAPI /ai/train result:", trainResult);
    } catch (e) {
      console.error("FastAPI /ai/train error", e.message || e);
      return req.error(500, "Eroare la apelul /ai/train: " + (e.message || e));
    }

    const maeRaw = Number(trainResult?.mae ?? 0);
    const mae_pct_raw = Number(trainResult?.mae_pct_of_mean ?? 0);
    const accFrac = Number(trainResult?.accuracy ?? 0);

    const mae = Number.isFinite(maeRaw) ? Number(maeRaw.toFixed(2)) : 0;
    const mae_pct_of_mean = Number.isFinite(mae_pct_raw) ? Number(mae_pct_raw.toFixed(2)) : 0;

    const accPct = Math.round(accFrac * 100);        

    const maxTr = await SELECT.one
      .from(Training_runs)
      .columns("max(training_run_id) as maxId");
    const nextTrId = (maxTr?.maxId ?? 0) + 1;

    await INSERT.into(Training_runs).entries({
      training_run_id: nextTrId,
      accuracy: accPct,
      mae: mae,
      mae_pct_of_mean: mae_pct_of_mean,
      last_trained: new Date().toLocaleString()
    });

    const dailyRows = await SELECT.from(Daily_sales).columns(
      "date",
      "quantity_sold",
      "final_stock",
      "promotion",
      "unit_price",
      "sales_channel",
      "product.product_id as product_id",
      "product.product_name as product_name",
      "product.category as category"
    );

    if (!dailyRows.length) {
      return req.error(
        400,
        "Nu există înregistrări în Daily_sales. Încarcă CSV-ul înainte de training."
      );
    }

    console.log("Daily_sales rows for prediction:", dailyRows.length);

    await DELETE.from(Predictions);

    const maxPred = await SELECT.one
      .from(Predictions)
      .columns("max(prediction_id) as maxId");
    let nextPredId = (maxPred?.maxId ?? 0) + 1;

    let count = 0;
    for (const ds of dailyRows) {
      const payload = {
        product_id: String(ds.product_id),
        product_name: ds.product_name,
        date: ds.date,
        quantity_sold: ds.quantity_sold,
        final_stock: ds.final_stock,
        promotion: ds.promotion,
        category: ds.category,
        unit_price: ds.unit_price,
        sales_channel: ds.sales_channel
      };

      try {
        const predRes = await axios.post(
          "http://localhost:8000/ai/predict",
          payload,
          { timeout: 240000 } 
        );
        const pred = predRes.data; // { predicted_future_demand_30d, should_restock }
        
        const shouldRestock = String(pred.should_restock) === "1";
        console.log(payload.product_id, pred.predicted_future_demand_30d, pred.should_restock, shouldRestock);
        await INSERT.into(Predictions).entries({
          prediction_id: nextPredId++,
          training_run_training_run_id: nextTrId,
          product_product_id: ds.product_id,
          predicted_future_demand_30d: pred.predicted_future_demand_30d,
          should_restock: shouldRestock,
        });

        count++;
      } catch (e) {
        console.error(
          "FastAPI /ai/predict error for product",
          ds.product_id,
          e.message || e
        );
        continue;
      }
    }

    console.log("Predictions inserted:", count);

    return {
      mae: mae,
      accuracy: accFrac,
      predictions: count
    };
  });


};
