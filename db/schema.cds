namespace db;

entity Products {
    key product_id : String(50);
    product_name : String;
    category : String;

    daily_sales : Association to many Daily_sales on daily_sales.product = $self;
    predictions : Association to many Predictions on predictions.product = $self;
}

entity Daily_sales { 
    key product : Association to Products;
    key date : Date;

    quantity_sold : Integer;
    final_stock : Integer;
    promotion: String;
    unit_price : Decimal(13,3);
    sales_channel : String;
}

entity Predictions {
    key prediction_id : Integer;

    training_run : Association to Training_runs;
    product : Association to Products;

    predicted_future_demand_30d: Decimal(13,3);
    should_restock: Boolean;
}

entity Training_runs {
    key training_run_id : Integer;

    accuracy : Integer;
    mae: Double;
    mae_pct_of_mean: Double;
    last_trained: String;

    predictions : Association to many Predictions on predictions.training_run = $self;
}

entity Datasets {
    key dataset_id: Integer;
    filename: String;
    mimeType: String;
    content  : LargeBinary @Core.MediaType : 'text/csv';
}
