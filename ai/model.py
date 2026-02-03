import pandas as pd
import numpy as np
from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor
from sklearn.preprocessing import LabelEncoder
from sklearn.metrics import accuracy_score, mean_absolute_error, r2_score

def load_and_preprocess_data(filepath):
    try:
        df = pd.read_csv(filepath)
    except FileNotFoundError:
        print("File not found.")
        return None, None, None

    df = df.rename(columns={
        "data": "date",
        "produs_id": "product_id",
        "nume_produs": "product_name",
        "cantitate_vanduta": "quantity_sold",
        "stoc_final": "ending_stock",
        "promotie": "promotion",
        "categorie": "category",
        "pret_unitar": "unit_price",
        "canal_vanzare": "sales_channel"
    })

    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values(by=["product_id", "date"])

    df["weekday"] = df["date"].dt.dayofweek
    df["month"] = df["date"].dt.month
    df["day"] = df["date"].dt.day

    def is_black_friday(row):
        if row.month == 11 and row.dayofweek == 4 and (23 <= row.day <= 30):
            return 1
        return 0

    df["is_black_friday"] = df["date"].apply(is_black_friday)
    df["is_winter_holiday"] = df["date"].apply(
        lambda x: 1 if (x.month == 12 and 20 <= x.day <= 26) else 0
    )

    df = pd.get_dummies(df, columns=["sales_channel"], prefix="channel")

    df["product_name_target_enc"] = df.groupby("product_name")["quantity_sold"].transform("mean")

    le_dict = {}
    for col in ["promotion", "category"]:
        le = LabelEncoder()
        df[f"{col}_encoded"] = le.fit_transform(df[col])
        le_dict[col] = le

    df["promotion_lag1"] = df.groupby("product_id")["promotion_encoded"].shift(1).fillna(0)

    df["rolling_mean_3d"] = df.groupby("product_id")["quantity_sold"].transform(
        lambda x: x.rolling(3, min_periods=1).mean()
    )
    df["rolling_mean_7d"] = df.groupby("product_id")["quantity_sold"].transform(
        lambda x: x.rolling(7, min_periods=1).mean()
    )
    df["rolling_mean_14d"] = df.groupby("product_id")["quantity_sold"].transform(
        lambda x: x.rolling(14, min_periods=1).mean()
    )
    df["rolling_mean_30d"] = df.groupby("product_id")["quantity_sold"].transform(
        lambda x: x.rolling(30, min_periods=1).mean()
    )

    df["rolling_std_7d"] = df.groupby("product_id")["quantity_sold"].transform(
        lambda x: x.rolling(7, min_periods=1).std().fillna(0)
    )
    df["rolling_std_30d"] = df.groupby("product_id")["quantity_sold"].transform(
        lambda x: x.rolling(30, min_periods=1).std().fillna(0)
    )

    df["lag_7d"] = df.groupby("product_id")["quantity_sold"].shift(7).fillna(0)

    indexer = pd.api.indexers.FixedForwardWindowIndexer(window_size=30)
    df["future_demand_30d"] = df.groupby("product_id")["quantity_sold"].transform(
        lambda x: x.rolling(window=indexer, min_periods=30).sum()
    )

    min_sales = df[df["quantity_sold"] > 0].groupby("product_id")["quantity_sold"].min()
    df["min_sales_qty"] = df["product_id"].map(min_sales).fillna(0)

    statistical_buffer = 1.65 * df["rolling_std_30d"] * np.sqrt(30)
    df["safety_buffer"] = np.maximum(statistical_buffer, df["min_sales_qty"])

    df["should_have_restocked"] = df.apply(
        lambda row: 1 if row["ending_stock"] < (row["future_demand_30d"] + row["safety_buffer"]) else 0,
        axis=1
    )

    channel_cols = [col for col in df.columns if col.startswith("channel_")]

    df_clean = df.dropna(subset=["future_demand_30d"])
    return df_clean, le_dict, channel_cols


def train_dual_models(df, channel_cols):
    features = [
        "rolling_mean_3d", "rolling_mean_7d", "rolling_mean_14d", "rolling_mean_30d",
        "rolling_std_7d", "rolling_std_30d",
        "lag_7d",
        "unit_price", "promotion_encoded", "promotion_lag1", "category_encoded",
        "weekday", "month", "is_black_friday", "is_winter_holiday",
        "product_name_target_enc"
    ] + channel_cols

    clf_features = features + ["ending_stock"]
    reg_features = features

    df = df.sort_values("date")
    split_index = int(len(df) * 0.75)
    cutoff_date = df.iloc[split_index]["date"]

    train = df[df["date"] < cutoff_date]
    test = df[df["date"] >= cutoff_date]

    clf = RandomForestClassifier(n_estimators=500, n_jobs=-1, random_state=42)
    clf.fit(train[clf_features], train["should_have_restocked"])

    pred_c = clf.predict(test[clf_features])
    print("Classifier Accuracy:", accuracy_score(test["should_have_restocked"], pred_c))

    reg = RandomForestRegressor(n_estimators=250, n_jobs=-1, random_state=42)
    reg.fit(train[reg_features], train["future_demand_30d"])

    pred_r = reg.predict(test[reg_features])
    print("R2:", r2_score(test["future_demand_30d"], pred_r))
    print("MAE %:", mean_absolute_error(test["future_demand_30d"], pred_r))

    return clf, reg
