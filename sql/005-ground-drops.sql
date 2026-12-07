-- 기존 CLAIMED 기록과 인벤토리는 그대로 둔다. 신규 무기는 개봉과 습득을 따로 저장한다.
ALTER TABLE rewards
  ADD COLUMN drop_rarity ENUM('COMMON','RARE','EPIC','LEGENDARY') NULL,
  ADD COLUMN ground_item_id SMALLINT UNSIGNED NULL,
  ADD COLUMN drop_opened_by BIGINT UNSIGNED NULL,
  ADD COLUMN drop_open_version BIGINT UNSIGNED NULL,
  ADD FOREIGN KEY (ground_item_id) REFERENCES items(id),
  ADD FOREIGN KEY (run_id, drop_opened_by) REFERENCES run_players(run_id,id);
