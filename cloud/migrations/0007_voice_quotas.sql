ALTER TABLE plans ADD COLUMN monthly_voice_chars INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plans ADD COLUMN daily_voice_requests INTEGER NOT NULL DEFAULT 0;

UPDATE plans
SET
  monthly_voice_chars = CASE slug
    WHEN 'free' THEN 25000
    WHEN 'starter' THEN 250000
    WHEN 'pro' THEN 1000000
    WHEN 'team' THEN 3000000
    ELSE monthly_voice_chars
  END,
  daily_voice_requests = CASE slug
    WHEN 'free' THEN 60
    WHEN 'starter' THEN 500
    WHEN 'pro' THEN 2000
    WHEN 'team' THEN 8000
    ELSE daily_voice_requests
  END;
