using db from '../db/schema';

@path: 'prediction'
service PredictionService {

  entity Products as projection on db.Products;
  entity Training_runs as projection on db.Training_runs;
  entity Predictions as projection on db.Predictions;

  @cds.redirection.target
  entity Daily_sales as projection on db.Daily_sales;

  entity Datasets as projection on db.Datasets;

  action uploadSalesCsv(
    filename: String,
    mimeType: String,
    contentBase64: String
  ) returns {
    dataset_id: Integer;
    upserted_products: Integer;
    updated_daily_sales: Integer;
  };

  action trainModel() returns {
    mae         : Double;
    accuracy    : Double;
    predictions : Integer;
  };

}
