INSERT OR REPLACE INTO plans (
  slug, name, monthly_price_cents, hosted_model_enabled,
  monthly_model_credit_cents, monthly_input_tokens, monthly_output_tokens, daily_requests
) VALUES
  ('free', 'Free / BYOK', 0, 0, 0, 0, 0, 100),
  ('starter', 'Starter', 1900, 1, 1200, 2000000, 300000, 500),
  ('pro', 'Pro', 4900, 1, 3500, 10000000, 1500000, 2000),
  ('team', 'Team', 9900, 1, 8000, 25000000, 4000000, 8000);
