-- 나중에 같은 상자를 열어도 최초 지급 시점의 버전을 반환한다.
ALTER TABLE rewards ADD COLUMN claimed_version BIGINT UNSIGNED NULL;
