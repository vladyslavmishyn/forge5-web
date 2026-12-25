CREATE TABLE mail_history (
  id bigserial PRIMARY KEY,
  recipient text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('confirm','signin','reminder')),
  transport text NOT NULL CHECK (transport IN ('SMTP','Gmail','Preview')),
  status text NOT NULL CHECK (status IN ('Sending','Accepted','Failed','Preview')),
  created_at timestamptz NOT NULL DEFAULT now()
);
