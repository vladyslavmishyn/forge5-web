ALTER TABLE mail_history DROP CONSTRAINT mail_history_kind_check;
ALTER TABLE mail_history ADD CONSTRAINT mail_history_kind_check
  CHECK (kind IN ('confirm','signin','reminder','test'));
