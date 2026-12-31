-- Only pending applications exist. A fresh id protects reapplications from stale decisions.
CREATE TABLE join_requests (
  id bigserial PRIMARY KEY,
  project_id bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  applicant_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE (project_id, applicant_id)
);
CREATE INDEX join_requests_applicant_idx ON join_requests (applicant_id);
