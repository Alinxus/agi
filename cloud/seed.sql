INSERT OR REPLACE INTO plans (
  slug, name, monthly_price_cents, hosted_model_enabled,
  monthly_model_credit_cents, monthly_input_tokens, monthly_output_tokens, daily_requests,
  monthly_voice_chars, daily_voice_requests
) VALUES
  ('free', 'Free / Hosted Starter', 0, 1, 300, 2000000, 250000, 100, 25000, 60),
  ('starter', 'Starter', 1900, 1, 1200, 2000000, 300000, 500, 250000, 500),
  ('pro', 'Pro', 4900, 1, 3500, 10000000, 1500000, 2000, 1000000, 2000),
  ('team', 'Team', 9900, 1, 8000, 25000000, 4000000, 8000, 3000000, 8000);
