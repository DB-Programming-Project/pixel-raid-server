-- 이전 시도의 타이머가 재실행되더라도 최초 전환 결과를 돌려준다.
ALTER TABLE stage_attempts ADD COLUMN advance_body JSON NULL;
