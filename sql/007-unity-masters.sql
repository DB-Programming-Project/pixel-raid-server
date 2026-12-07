START TRANSACTION;
UPDATE monsters SET name = ELT(id, '해골 검사', '해골 방패병', '해골 궁수', '해골 마법사', '해골 돌격병',
  '해골 폭탄병', '해골 사제', '해골 기사', '해골 암살자', '해골 군주') WHERE tier=1 AND id BETWEEN 1 AND 10;
UPDATE monster_families SET boss_name='해골 군주' WHERE tier=1;

-- 업데이트 이전에 생성된 미개봉 상자도 희귀도를 한 번만 결정한다.
UPDATE rewards SET drop_rarity = ELT(INTERVAL(RAND()*100,0,55,85,97),'COMMON','RARE','EPIC','LEGENDARY')
WHERE kind='ITEM' AND status='PENDING' AND drop_rarity IS NULL;

-- 습득 이력은 보존하고 이전 버전에서 장착한 궁극기 슬롯만 비운다.
UPDATE player_skills SET slot=NULL WHERE slot='R';

-- 선택 대기 중인 궁극기 옵션을 같은 직업의 중복 없는 일반 스킬로 교체한다.
WITH blocked AS (
  SELECT o.id, f.id AS offer_id, ROW_NUMBER() OVER (PARTITION BY f.id ORDER BY o.option_no) AS pos
  FROM augment_options o JOIN skills s ON s.id=o.skill_id
  JOIN augment_offers f ON f.id=o.offer_id WHERE f.status='PENDING' AND s.kind='ult'
), candidates AS (
  SELECT f.id AS offer_id, s.id AS skill_id, ROW_NUMBER() OVER (PARTITION BY f.id ORDER BY s.id) AS pos,
    CASE WHEN h.id IS NULL THEN 'LEARN' WHEN h.skill_level>=2 AND NOT h.is_evolved THEN 'EVOLVE' ELSE 'UPGRADE' END AS kind
  FROM augment_offers f JOIN run_players p ON p.id=f.run_player_id
  JOIN skills s ON s.class_id=p.class_id AND s.kind<>'ult'
  LEFT JOIN player_skills h ON h.run_player_id=p.id AND h.skill_id=s.id
  WHERE f.status='PENDING' AND NOT EXISTS (SELECT 1 FROM augment_options o WHERE o.offer_id=f.id AND o.skill_id=s.id)
)
UPDATE augment_options o JOIN blocked b ON b.id=o.id
JOIN candidates c ON c.offer_id=b.offer_id AND c.pos=b.pos SET o.skill_id=c.skill_id,o.kind=c.kind;
COMMIT;
