# Supply Chain Prediction

## 1. Overview

This project implements a hybrid solution for demand prediction and restock recommendation for supply chain management. The solution uses a historical sales dataset to train Machine Learning models (Random Forest) that estimate 30-day demand and stock-out risk.

## 2. Technical Architecture

The architecture uses three distinct layers, facilitating maintenance and scalability.

### 2.1 Components

| Component | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | SAP UI5 | User interface for dashboard visualization, model metrics, and CSV data upload (`Data Upload`). |
| **Backend & DB** | SAP CAP (Node.js) with SQLite | Exposes data via OData v4. Manages persistence for transactional data (`Daily_sales`), training metadata (`Training_runs`), and predictions. |
| **AI/ML Service** | Python (FastAPI, scikit-learn) | Provides REST services for **Training** (`/ai/train`) and **Prediction** (`/ai/predict`). Uses Random Forest models. |

### 2.2 Database Schema (CAP Entities)
Key entities managed through the OData v4 service (`PredictionService`):

| Entity | Description | Key Details |
| :--- | :--- | :--- |
| `Products` | Product details. | `product_id`, `product_name`, `category`. |
| `Daily_sales` | Daily sales records. | Composite key from `product` and `date`. Contains `quantity_sold` and `final_stock`. |
| `Training_runs` | ML training logs. | `accuracy`, `mae` (Mean Absolute Error), `mae_pct_of_mean`, `last_trained`. |
| `Predictions` | Prediction results. | `predicted_future_demand_30d`, `should_restock`. |
| `Datasets` | Stores uploaded CSV files as `LargeBinary`. | `filename`, `content`. |

## 3. Installation and Environment Setup

Node.js and Python are required to run the project.

### 3.1. Backend Setup (CAP)

1.  Install Node.js dependencies:
    ```bash
    npm install
    ```
2.  Start the CAP service:
    ```bash
    npm start # Runs 'cds serve'
    ```


### 3.2. UI5 Setup

1.  Install Node.js dependencies in the `app` directory:
    ```bash
    npm install
    ```
2.  Start the UI5 service:
    ```bash
    npm start # Runs 'ui5 serve -o index.html'
    ```

### 3.3. AI Service Setup

1.  Install Python dependencies from the `ai` directory:
    ```bash
    pip install -r requirements.txt
    ```

2. Start the AI service:
    ```bash
    uvicorn api:app --reload
    ```

### 3.4. API Endpoints (FastAPI)

| Method | Path | Description |
| :--- | :--- | :--- |
| `POST` | `/ai/train` | Trains the ML models with an uploaded CSV file and saves artifacts (`.pkl`). |
| `POST` | `/ai/predict` | Performs a demand and stock prediction for a single product entry. |

---

## 4. Machine Learning Models (`full_training.py`)

The project uses two **Random Forest** models trained on the same data, with a **75/25** dataset split for training/testing, based on a chronological *time-split*.

### 4.1. Features (Feature Engineering)
Data preprocessing includes:
* **Rolling Statistics:** Dynamic averages (`rolling_mean_X`) and standard deviations (`rolling_std_X`) over 3, 7, 14, and 30 days.
* **Lag Features:** Sales lagged by 7 days (`lag_7d`).
* **Time-based Features:** Day of week, month, and boolean flags for special events (`is_black_friday`, `is_winter_holiday`).
* **Encoding:** `Label Encoding` for `promotion` and `category`.

### 4.2. Trained Models

| Model | Type | Target Variable | Purpose |
| :--- | :--- | :--- | :--- |
| **`demand_regressor.pkl`** | Regression | `future_demand_30d` | Predicts the total quantity sold in the next 30 days. |
| **`restock_classifier.pkl`**| Classification | `should_have_restocked` | Binary prediction (1/0) whether restocking is needed. |

### 4.3. Restock Logic (Safety Stock)

The classifier is based on a *safety buffer* logic. A restock is recommended if the final stock is below the forecasted demand **plus a statistical buffer**:

```math
\text{Restock} \Leftrightarrow
\text{final\_stock} < \left(\text{future\_demand\_30d} + \text{safety\_buffer}\right)
```

Where `safety_buffer` is calculated as:
```math
\text{safety\_buffer} = \max\!\left(1.65 \times \sigma_{30d} \times \sqrt{30},\ \text{min\_sales\_qty}\right)
```


---

## 5. UI5 Features

### 5.1. Dashboard (`Dashboard.view.xml`)
Displays model performance and forecast summary:

* **Model Overview:** Shows `accuracy`, `mae`, and `mae_pct_of_mean` fetched from the most recent `Training_runs` record.
* **Predictions Table (`forecastTable`):** For each product, displays:
    * `Current Stock` (from `Daily_sales.final_stock`).
    * `Forecast 30 days` (from `Predictions.predicted_future_demand_30d`).
    * **Delta:** Difference: `Current Stock` - `Forecast 30 days`.
    * **Risk:** Risk level calculated based on `Delta`:
        * **HIGH:** If `Delta < 0`.
        * **MEDIUM:** If `0 <= Delta < 50`.
        * **LOW:** If `Delta >= 50`.

### 5.2. Data Upload (`DataUpload.view.xml`)
Allows CSV file upload.

* **Endpoint:** Data is sent to the CAP action `uploadSalesCsv` as Base64 encoded JSON payload.
* **Required format:** `date, product_id, product_name, category, quantity_sold, final_stock, unit_price, promotion, sales_channel`.
* **Train Status:** The "Train on new data" button is currently a *placeholder* and displays a message.
