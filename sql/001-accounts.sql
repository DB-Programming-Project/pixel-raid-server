-- 기존 게스트는 두 필드를 NULL로 유지한다.
ALTER TABLE users
  ADD COLUMN login_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
  ADD COLUMN password_hash VARCHAR(255) CHARACTER SET ascii NULL,
  ADD UNIQUE KEY uq_users_login_id (login_id);
