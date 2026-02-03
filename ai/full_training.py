import os
import pandas as pd
import numpy as np
from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor
from sklearn.preprocessing import LabelEncoder
from sklearn.metrics import accuracy_score, mean_absolute_error, r2_score
import joblib

def load_and_preprocess_data(filepath):
    if not os.path.exists(filepath):
        return None, None, None

    df = pd.read_csv(filepath)
    df['date'] = pd.to_datetime(df['date'])
    df = df.sort_values(by=['product_id', 'date']).reset_index(drop=True)

    # weekday, month, day
    df['day_of_week'] = df['date'].dt.dayofweek
    df['month'] = df['date'].dt.month
    df['day'] = df['date'].dt.day

    # Black Friday heuristic: November, weekday==4 (Friday), day 23..30
    def is_black_friday(dt):
        return 1 if (dt.month == 11 and dt.dayofweek == 4 and 23 <= dt.day <= 30) else 0

    df['is_black_friday'] = df['date'].apply(is_black_friday)
    df['is_winter_holiday'] = df['date'].apply(lambda x: 1 if (x.month == 12 and 20 <= x.day <= 26) else 0)

    df = pd.get_dummies(df, columns=['sales_channel'], prefix='channel')

    df['product_name_target_enc'] = df.groupby('product_name')['quantity_sold'].transform('mean')

    le_dict = {}
    for col in ['promotion', 'category']:
        le = LabelEncoder()
        df[col] = df[col].astype(str).fillna("nan")
        df[f'{col}_encoded'] = le.fit_transform(df[col])
        le_dict[col] = le

    df['promotion_lag1'] = df.groupby('product_id')['promotion_encoded'].shift(1).fillna(0)

    df['rolling_mean_3d'] = df.groupby('product_id')['quantity_sold'].transform(lambda x: x.rolling(3, min_periods=1).mean())
    df['rolling_mean_7d'] = df.groupby('product_id')['quantity_sold'].transform(lambda x: x.rolling(7, min_periods=1).mean())
    df['rolling_mean_14d'] = df.groupby('product_id')['quantity_sold'].transform(lambda x: x.rolling(14, min_periods=1).mean())
    df['rolling_mean_30d'] = df.groupby('product_id')['quantity_sold'].transform(lambda x: x.rolling(30, min_periods=1).mean())

    df['rolling_std_7d'] = df.groupby('product_id')['quantity_sold'].transform(lambda x: x.rolling(7, min_periods=1).std().fillna(0))
    df['rolling_std_30d'] = df.groupby('product_id')['quantity_sold'].transform(lambda x: x.rolling(30, min_periods=1).std().fillna(0))

    df['lag_7d'] = df.groupby('product_id')['quantity_sold'].shift(7).fillna(0)

    indexer = pd.api.indexers.FixedForwardWindowIndexer(window_size=30)
    df['future_demand_30d'] = df.groupby('product_id')['quantity_sold'].transform(lambda x: x.rolling(window=indexer, min_periods=30).sum())

    min_sales = df[df['quantity_sold'] > 0].groupby('product_id')['quantity_sold'].min()
    df['min_sales_qty'] = df['product_id'].map(min_sales).fillna(0)

    statistical_buffer = 1.65 * df['rolling_std_30d'] * np.sqrt(30)
    df['safety_buffer'] = np.maximum(statistical_buffer, df['min_sales_qty'])

    df['should_have_restocked'] = df.apply(
        lambda row: 1 if row['final_stock'] < (row['future_demand_30d'] + row['safety_buffer']) else 0,
        axis=1
    )

    canal_cols = [c for c in df.columns if c.startswith('channel_')]

    df_clean = df.dropna(subset=['future_demand_30d']).reset_index(drop=True)

    return df_clean, le_dict, canal_cols


def train_dual_models_time_split(df, canal_cols, clf_n_estimators=500, reg_n_estimators=250, random_state=42):
    market_features = [
        'rolling_mean_3d', 'rolling_mean_7d', 'rolling_mean_14d', 'rolling_mean_30d',
        'rolling_std_7d', 'rolling_std_30d',
        'lag_7d',
        'unit_price', 'promotion_encoded', 'promotion_lag1', 'category_encoded',
        'day_of_week', 'month', 'is_black_friday', 'is_winter_holiday',
        'product_name_target_enc'
    ] + canal_cols

    clf_features = market_features + ['final_stock']
    reg_features = market_features

    df = df.sort_values('date').reset_index(drop=True)

    split_index = int(len(df) * 0.75)
    if split_index <= 0 or split_index >= len(df):
        raise ValueError("Dataset too small or split index invalid for 75% time split.")

    cutoff_date = df.iloc[split_index]['date']

    train = df[df['date'] < cutoff_date].reset_index(drop=True)
    test = df[df['date'] >= cutoff_date].reset_index(drop=True)

    X_train_c = train[clf_features]
    y_train_c = train['should_have_restocked']
    X_test_c = test[clf_features]
    y_test_c = test['should_have_restocked']

    clf = RandomForestClassifier(n_estimators=clf_n_estimators, n_jobs=-1, random_state=random_state)
    clf.fit(X_train_c, y_train_c)

    y_pred_c = clf.predict(X_test_c)
    acc = accuracy_score(y_test_c, y_pred_c)

    X_train_r = train[reg_features]
    y_train_r = train['future_demand_30d']
    X_test_r = test[reg_features]
    y_test_r = test['future_demand_30d']

    reg = RandomForestRegressor(n_estimators=reg_n_estimators, n_jobs=-1, random_state=random_state)
    reg.fit(X_train_r, y_train_r)

    y_pred_r = reg.predict(X_test_r)
    mae = mean_absolute_error(y_test_r, y_pred_r)
    r2 = r2_score(y_test_r, y_pred_r)

    target_mean = y_test_r.mean()
    mae_pct_of_mean = (mae / target_mean) * 100.0 if (target_mean != 0 and not np.isnan(target_mean)) else None

    metrics = {
        "classifier_accuracy": float(acc),
        "regressor_mae": float(mae),
        "regressor_mae_pct_of_mean": float(mae_pct_of_mean) if mae_pct_of_mean is not None else None,
    }

    return clf, reg, clf_features, reg_features, metrics


def train(filepath, save_dir=".", clf_n_estimators=500, reg_n_estimators=250, random_state=42):
    df, encoders, canal_cols = load_and_preprocess_data(filepath)
    if df is None:
        return {"status": "error", "message": "file not found or could not be loaded."}

    clf, reg, clf_features, reg_features, metrics = train_dual_models_time_split(
        df, canal_cols, clf_n_estimators=clf_n_estimators, reg_n_estimators=reg_n_estimators, random_state=random_state
    )

    final_clf = RandomForestClassifier(n_estimators=clf_n_estimators, n_jobs=-1, random_state=random_state)
    final_reg = RandomForestRegressor(n_estimators=reg_n_estimators, n_jobs=-1, random_state=random_state)

    final_clf.fit(df[clf_features], df['should_have_restocked'])
    final_reg.fit(df[reg_features], df['future_demand_30d'])

    os.makedirs(save_dir, exist_ok=True)
    joblib.dump(final_clf, os.path.join(save_dir, "restock_classifier.pkl"))
    joblib.dump(final_reg, os.path.join(save_dir, "demand_regressor.pkl"))
    joblib.dump(encoders, os.path.join(save_dir, "label_encoders.pkl"))
    joblib.dump(canal_cols, os.path.join(save_dir, "canal_columns.pkl"))

    metrics.update({"status": "success", "saved_to": os.path.abspath(save_dir)})
    return metrics


if __name__ == "__main__":
    _ = train("date_vanzari_final_merge.csv")
