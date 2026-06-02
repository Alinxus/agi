UPDATE plans
SET
  name = 'Free / Hosted Starter',
  hosted_model_enabled = 1,
  monthly_model_credit_cents = 300,
  monthly_input_tokens = 500000,
  monthly_output_tokens = 75000,
  daily_requests = 100
WHERE slug = 'free';

