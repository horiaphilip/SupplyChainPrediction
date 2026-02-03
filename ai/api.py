from fastapi import FastAPI, UploadFile, File, HTTPException
import shutil
import joblib
from pydantic import BaseModel
from full_training import train
import pandas as pd 

app = FastAPI()

def try_load_artifacts():
    try:
        clf = joblib.load("restock_classifier.pkl")
        reg = joblib.load("demand_regressor.pkl")
        enc = joblib.load("label_encoders.pkl")
        canal = joblib.load("canal_columns.pkl")
        return clf, reg, enc, canal
    except Exception:
        return None, None, None, []

clf_model, reg_model, encoders, canal_cols = try_load_artifacts()

class ProductInput(BaseModel):
    product_id: str
    product_name: str
    date: str
    quantity_sold: float
    final_stock: float
    promotion: str
    category: str
    unit_price: float
    sales_channel: str

def preprocess_single(input: ProductInput):
    df = pd.DataFrame([input.dict()])

    df["date"] = pd.to_datetime(df["date"])

    df["day_of_week"] = df["date"].dt.dayofweek
    df["month"] = df["date"].dt.month
    df["day"] = df["date"].dt.day

    def is_black_friday(dt):
        return 1 if dt.month == 11 and dt.dayofweek == 4 and 23 <= dt.day <= 30 else 0

    df["is_black_friday"] = df["date"].apply(is_black_friday)

    df["is_winter_holiday"] = df["date"].apply(lambda x: 1 if (x.month == 12 and 20 <= x.day <= 26) else 0)

    for col in ["promotion", "category"]:
        if encoders and col in encoders:
            known_classes = set(encoders[col].classes_)
            df[col] = df[col].astype(str).apply(lambda x: x if x in known_classes else "nan") 
            df[f"{col}_encoded"] = encoders[col].transform(df[col])
        else:
            df[f"{col}_encoded"] = 0

    for col in canal_cols:
        df[col] = 1 if col == f"channel_{input.sales_channel}" else 0


    df["rolling_mean_3d"] = df["quantity_sold"]
    df["rolling_mean_7d"] = df["quantity_sold"]
    df["rolling_mean_14d"] = df["quantity_sold"]
    df["rolling_mean_30d"] = df["quantity_sold"]
    df["rolling_std_7d"] = 0
    df["rolling_std_30d"] = 0
    df["lag_7d"] = 0
    df["promotion_lag1"] = df["promotion_encoded"]
    df["product_name_target_enc"] = 0

    reg_features = [
        'rolling_mean_3d', 'rolling_mean_7d', 'rolling_mean_14d', 'rolling_mean_30d',
        'rolling_std_7d', 'rolling_std_30d',
        'lag_7d',
        'unit_price', 'promotion_encoded', 'promotion_lag1', 'category_encoded',
        'day_of_week', 'month', 'is_black_friday', 'is_winter_holiday',
        'product_name_target_enc'
    ] + canal_cols

    clf_features = reg_features + ['final_stock']

    return df, reg_features, clf_features

@app.post("/ai/predict")
def predict(item: ProductInput):
    global reg_model, clf_model

    if reg_model is None: 
        raise HTTPException(status_code=400, detail="Models not available. Train via /train first.")

    df, reg_features, clf_features = preprocess_single(item)

    demand_pred = float(reg_model.predict(df[reg_features])[0])
    
    should_restock_calculated = 1 if item.final_stock < demand_pred else 0

    return {
        "predicted_future_demand_30d": demand_pred, 
        "should_restock": should_restock_calculated
    }

@app.post("/ai/train")
async def train_route(file: UploadFile = File(...)):
    global clf_model, reg_model, encoders, canal_cols

    file_location = f"./{file.filename}"
    with open(file_location, "wb") as f:
        shutil.copyfileobj(file.file, f)

    result = train(file_location, save_dir=".")

    if result.get("status") != "success":
        raise HTTPException(status_code=500, detail={"message": "Training failed", "result": result})

    try:
        clf_model = joblib.load("restock_classifier.pkl")
        reg_model = joblib.load("demand_regressor.pkl")
        encoders = joblib.load("label_encoders.pkl")
        canal_cols = joblib.load("canal_columns.pkl")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Training succeeded but failed to load artifacts: {e}")

    return {
        "mae": result.get("regressor_mae"),
        "mae_pct_of_mean": result.get("regressor_mae_pct_of_mean"),
        "accuracy": result.get("classifier_accuracy"),
    }

@app.get("/")
def root():
    return {"message": "API is running."}
