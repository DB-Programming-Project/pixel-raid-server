-- 같은 전투 결과의 재전송에는 최초 커밋의 응답을 돌려준다.
ALTER TABLE stage_attempts
  ADD COLUMN server_result_id VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN result_body JSON NULL,
  ADD UNIQUE KEY uq_run_result (run_id, server_result_id);
