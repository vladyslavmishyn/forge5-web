CREATE TABLE event_reminders (
  user_id bigint REFERENCES users(id) ON DELETE CASCADE,
  event_at timestamptz NOT NULL,
  retry_at timestamptz NOT NULL,
  sent_at timestamptz,
  PRIMARY KEY (event_at, user_id)
);
