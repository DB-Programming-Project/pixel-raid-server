# 보스 레이드 B 담당 서버

Node.js 24와 npm으로 실행합니다.

~~~powershell
npm.cmd ci
Copy-Item .env.example .env
# .env의 JWT_SECRET에 로컬 개발용 값을 입력합니다.
npm.cmd start
npm.cmd test
~~~

- 기본 주소는 http://127.0.0.1:3000 입니다. 상태 확인은 GET /health를 사용합니다.
- GET /api/rooms와 POST /api/rooms는 Authorization Bearer JWT를 받습니다. Socket.IO는 auth.token에 같은 JWT를 받습니다.
- JWT는 HS256을 사용합니다. 로그인 JWT의 문자열 sub는 MySQL auth_sessions의 활성 토큰 SHA-256과 대조합니다. 기존 테스트 JWT는 숫자 userId와 문자열 nickname을 사용합니다. 로그인 API와 JWT_SECRET 및 세션 저장 방식을 맞춥니다.
- 브라우저 프론트의 주소를 CLIENT_ORIGINS에 지정합니다. 여러 주소는 쉼표로 구분합니다.
- 통합 테스트가 자체 테스트 JWT를 발급하고 클라이언트로 접속합니다.
- 게임 중에는 연결이 끊기기 전에 사용했던 JWT로 30초 안에 재접속하고 같은 방에 `room:join`을 보냅니다. 성공 응답의 `attemptId`와 `nextSeq`에서 입력을 이어갑니다.

## 이번에 받은 기준 문서

- API · DB · ERD는 각각 `THE_LAST_RAID_API-1.html`, `THE_LAST_RAID_DB-1.html`, `THE_LAST_RAID_ERD-1.html`을 기준으로 합니다. 접미사 없는 이전본과 내용이 다릅니다.
- 게임 진행과 B 담당 범위는 `THE_LAST_RAID_GAME__.html`과 `THE_LAST_RAID_.html`을 참고합니다. 서버 정의서의 REST 11개, 회원가입·JWT 전환, Socket.IO 이름과 경로는 팀 합의 항목입니다.
- `github_guide.html`과 `-1`, `-2`는 동일합니다. `boss-raid-api.html`과 `boss-raid-api-1.html`도 동일하며 기존 JWT·Socket.IO 계약의 참고본입니다.
- `THE_LAST_RAID____.html`과 `THE_LAST_RAID____-1.html`은 동일합니다. `_____.html`은 제목이 비슷하지만 내용이 다른 모션 자료입니다. `_.html`, `__.html`, `___.html`, `THE_LAST_RAID_STAGE1_V11.html`도 서로 다른 그래픽 참고 자료입니다.

## B 서버 로컬 연동

1. `room:join` → `lobby:ready` → 방장 `game:start`. 접속 중인 4명이 준비하면 모두 Lv.1, 무직, 무장비로 바로 1-1에 진입합니다. 방 생성 후 방장이 아직 소켓으로 입장하지 않았다면 30초간 방장 자리를 예약합니다. 시간이 지나면 먼저 들어온 참가자가 방장을 맡습니다.
2. `stage:start`와 `game:snapshot`의 `attemptId`를 사용합니다. `input:move`, `input:attack`, `input:cast`에 시도 ID와 플레이어별 증가하는 정수 `seq`를 전달합니다.
3. `chest:open`에 현재 `attemptId`를 전달합니다. 1-1~1-4에서 상자당 한 명에게 아직 배정되지 않은 직업을 지급하고, 1-5~1-9에서는 레이드 인벤토리에 무기 1개를 지급합니다. `loot:result`의 `recipientId`는 실제 수령자입니다. 장착은 본인 인벤토리의 `inventoryId`로 `loot:equip`을 호출합니다.
4. 1-10, 2-10, 3-10, 4-10에서는 4명이 레벨업하며 개인별 `player:levelup`에서 증강 후보 3개를 받습니다. `card:pick`에 현재 `attemptId`와 후보 `index`를 전달합니다. 새 일반 스킬을 배우면 Q/E/C 중 하나, 궁극기를 배우면 R을 `slot`으로 전달합니다. 스킬 강화에는 슬롯을 생략합니다. 이미 사용 중인 슬롯의 스킬은 보유 목록에 남고 슬롯만 해제됩니다. 본인 스킬은 `skill:changed`와 재접속 스냅샷으로 받습니다. 보상 및 카드 선택 완료 후 방장이 `portal:enter`로 진행합니다. 전멸 후에는 네 명이 접속한 상태에서 방장이 `stage:retry`로 같은 스테이지를 다시 시작합니다. 두 요청 모두 현재 `attemptId`를 받습니다.

로컬에서 1-1~4-10까지 임시 해골·슬라임·골렘·늑대 AI를 사용합니다. 1-10, 2-10, 3-10의 증강을 마치면 다음 종족 구간으로 이동하며, 4-10 이후에는 미구현인 5-1 진입이 차단됩니다. 슬라임 군주는 강타와 산성 지대를, 고대 암석 골렘은 지진과 낙석을, 붉은 달의 늑대왕은 돌진과 둔화 울부짖기를 번갈아 사용합니다. 늑대 돌진은 전조 위치로 이동하며 `boss:dash`를 전송합니다. 체력·피해·전조 수치는 검증용입니다. MySQL에서 DRAFT 스테이지는 개발용 설정을 명시적으로 켠 경우에만 진입할 수 있습니다. 장비 목록은 DB 정의서의 무기 28종을 사용합니다. 로컬 기본값은 메모리 저장소와 기존 JWT·Socket.IO 진입점입니다. MySQL 모드는 아래에 설명하며, 실제 RDS 배포와 최신 25개 REST·raw WebSocket 계약 연동은 남아 있습니다. 직업당 기본 Q 스킬과 추가 증강 후보 2종을 연결했습니다. 탱커는 직업 배정 시 Q에 도끼 휘두르기, R에 절대방어를 받습니다. 이후 R에 버서커 모드를 배우면 절대방어의 슬롯이 비워집니다. 서버는 회전베기의 연속 범위 타격, 파이어볼 화상, 체인 라이트닝 연속 타격, 방패 돌진과 기절, 버서커의 공격력·이동속도·피해 감소를 판정합니다. 돌진 및 기절은 `player:dash`와 `boss:stunned`로 전달합니다. Lv.3부터 마법사는 이동을 둔화시키는 아이스 스피어를, 궁수는 6초 동안 독 피해를 주는 독화살을 증강 후보로 받을 수 있습니다. Lv.4부터 검사는 돌진 중 0.3초간 보호받는 돌진 베기를, 탱커는 6초간 실제 준 피해의 25%를 회복하는 피의 갈증을 증강 후보로 받을 수 있습니다. 돌진 거리와 공격 피해는 검증용입니다. 나머지 스킬과 고유 효과, 진화, 이후 스테이지의 AI와 밸런스가 남아 있습니다.

검기와 다크 오브는 목표 방향으로 날아가며, 다발 사격은 화살 5발의 적중을 각각 계산합니다. 폭탄 화살은 충돌하거나 목표 지점에 도달하면 폭발합니다. 프론트는 `fx:projectile`의 출발점·방향·속도·사거리와 `fx:explosion`의 위치·범위로 연출하고, HP 변화는 서버의 `fx:hit`를 사용합니다.

아이템 양도 제안은 같은 직업의 팀원을 전제로 합니다. 현재 레이드는 직업을 중복 없이 배정하므로, 양도 대상을 어떻게 허용할지는 팀 결정이 필요합니다.

보상 구간에는 `skill:slot`에 `{ attemptId, skillId, slot }`을 보내 보유 스킬을 재편성할 수 있습니다. `skillId`는 숫자이며 `slot: null`은 해제입니다. 일반 스킬은 Q/E/C, 궁극기는 R에만 배치할 수 있고, 기존 스킬이 있는 슬롯에 배치하면 기존 스킬의 슬롯만 해제됩니다. 서버는 반영된 목록을 본인에게 `skill:changed`로 전달합니다. 변경 내용은 MySQL 모드에서 저장되며 재접속 스냅샷에서도 확인할 수 있습니다. 전투 중과 이전 시도 ID로는 변경할 수 없습니다.

## Unity 전투 계약

- 맵은 1280×720px이며 Y가 아래로 증가합니다. Unity 어댑터는 이 좌표를 타일과 Y-위 좌표로 변환합니다. `input:move`의 WASD 필드는 `dx`, `dy`이며 기존 HTML은 `x`, `y` 클릭 입력을 사용합니다.
- `game:snapshot.enemies`에는 해골 본체 및 부하의 ID와 `act`, `tele`이 있습니다. `monster:action`은 `enemyId`, `act`, 최초 전조를 보냅니다. 후속 전조는 스냅샷을 따릅니다. 주 몬스터를 잡으면 남은 부하도 종료되고 같은 스테이지의 보상은 한 번만 생성됩니다.
- 일반 스킬 32종의 기본·진화 판정과 해골 10종의 전투 데이터는 Unity 브랜치 `c2373a0`의 `SkillData.cs`, `MonsterData.cs`에서 추출한 `src/unity-rules.json`을 사용합니다. MySQL 모드에서 R은 예약 슬롯입니다. 메모리 연습에서는 이전 탱커 R과 협동기를 사용할 수 있습니다.
- MySQL 모드에서는 A의 `/api/v1`과 B의 `/api/rooms` 및 Socket.IO가 같은 DB와 JWT 비밀값을 사용합니다. 신규 DB에 `db/schema.sql`, 기존 구형 슬롯 DB에 `db/migrate-unity-slots.sql` 적용 후, A 서버의 `sql/001-*.sql`부터 `sql/008-*.sql`까지 아직 적용하지 않은 파일을 번호순으로 실행합니다. `sql/008-unity-stage-combat.sql`은 몬스터 데이터를 저장하며 발행 상태를 변경하지 않습니다.
- MySQL 무기 보상은 `loot:dropped` 후 `loot:pickup { attemptId, rewardId }`로 습득합니다. 개봉은 60px, 습득은 50px 이내이며 무기 직업이 일치해야 합니다. 메모리 모드의 기존 HTML 연습은 자동 지급을 사용합니다.
- A REST의 토큰은 `iss=pixel-raid`, `aud=pixel-raid-client`, 만료 및 고유 세션을 확인합니다. 개발 편의용 기존 JWT는 기존 흐름을 사용합니다.

## 협동 필살기

탱커가 R 절대방어를 쓰면 시전 위치에 반경 145, 5초 방벽이 생깁니다. 보스 최대 HP의 30%만큼 누적 피해를 주면 게이지가 차며, 네 명이 모두 접속·생존하고 방벽 범위 안에 있으면 G 버튼에서 `combo_start`를 보낼 수 있습니다.

`combo_started`의 `comboId`와 `keys`를 사용해 각 참가자가 `combo_input`을 보냅니다. 두 요청에 현재 `attemptId`와 증가하는 `seq`가 필요합니다. 로컬 검증 규칙은 3초 이내에 네 명이 각각 Q/E/C/G를 순서대로 입력하는 것입니다. 방벽 잔여 시간이 더 짧으면 그 시간이 제한입니다. 성공 시 보스 최대 HP의 35%를 피해로 적용합니다. 방벽 범위를 벗어나거나 연결이 끊기고, 제한 시간이 지나면 피해 없이 종료합니다. 시작할 때 게이지를 소비하며 협동 필살기 자체의 피해는 게이지를 충전하지 않습니다.

클라이언트는 `barrier_state`, `combo_started`, `combo_progress`, `combo_resolved`와 `game:snapshot.coop`를 이용해 UI를 표시할 수 있습니다. 발동 조건의 수치는 로컬 검증용이며 픽셀 연출과 입력 UI는 프론트 연동이 필요합니다.

## EC2에서 MySQL 저장소 사용

`GET /health`는 서버 프로세스 응답, `GET /ready`는 저장소 준비 상태를 확인합니다. MySQL 사용 시 준비 확인에 실패하면 503을 반환합니다. EC2에서 연결만 점검할 때는 `npm run check:db`를 실행합니다. 게임 서버와 연결 점검 도구 모두 같은 DB 환경변수와 RDS CA 파일을 사용합니다.

네트워크 포트 없이 전투와 4인 레이드 상태 전이를 검증하려면 `npm run test:local`을 실행합니다. 이 테스트는 로컬 Socket.IO 어댑터를 대신하는 테스트 더블을 사용합니다. 브라우저나 실제 MySQL을 사용하는 테스트 명령은 아래에 있습니다.

빈 개발 DB에 [인프라 저장소의 schema.sql](https://github.com/DB-Programming-Project/pixel-raid-infra/blob/feat/mysql-schema/db/schema.sql)을 먼저 적용합니다. EC2의 실행 환경에 `DB_STORAGE=mysql`, `DB_HOST`(RDS 엔드포인트), `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL_CA`(EC2에 있는 RDS CA 번들 경로)를 설정합니다. 전용 애플리케이션 계정을 사용합니다. 로컬 기본값은 `DB_STORAGE=memory`입니다.

MySQL 모드에서 JWT의 `userId`는 DB에 이미 존재하는 `users.id`여야 합니다. 시작 시 테이블 연결을 검증하며, 방장이 레이드를 시작하면 판과 참가자를 저장합니다. 직업 추첨·무기 보상·인벤토리는 단일 트랜잭션으로 커밋하고 무기 교체도 저장합니다. 레이드 진행 상태는 전투 메모리와 DB 보상 기록을 함께 사용합니다. 증강 후보, 선택 결과와 QECR 편성은 MySQL에 저장합니다. 전투 시도는 시작 시 ACTIVE로 기록하고 전멸하면 FAILED로 변경합니다. 재도전은 같은 스테이지에 새 시도를 기록하며 클리어 보상은 성공한 시도에만 연결합니다. 서버 재시작 후 기존 전투 복구는 별도 작업입니다.

DB 초기 데이터는 `DRAFT`입니다. 검증된 스테이지만 발행합니다. 임시 전투 수치로 별도 개발 DB를 검증할 때만 `DB_ALLOW_DRAFT=true`를 설정할 수 있습니다. 실제 연동은 1-1 직업 상자 개봉 후 `rewards`와 `run_players`, 1-5 무기 보상과 장착 후 `inventory`를 조회해 확인합니다.

### 저장 검증 테스트

스키마와 초기 데이터가 있는 개발 DB에서 앱과 동일한 `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL_CA`를 설정합니다. 검증용으로 이미 존재하는 네 계정의 `users.id`를 쉼표로 구분해 `DB_TEST_USER_IDS`에 넣고 다음 명령을 실행합니다. .env를 사용하는 경우 비밀번호는 로컬 파일에만 저장합니다.

~~~bash
node --env-file-if-exists=.env --test --test-name-pattern='MySQL persists' test/raid.test.js
~~~

이 테스트는 1-1~1-10을 실제 소켓으로 진행하고, 서버와 연결 풀을 닫은 뒤 새 DB 연결에서 직업 보상 4건, 무기 보상과 장착 상태, 4명의 증강 선택과 슬롯 저장 결과를 조회합니다. 성공 시 검증한 레이드 ID를 출력합니다. 각 실행은 검증용 레이드 기록을 개발 DB에 남깁니다. `DB_TEST_USER_IDS`를 설정하지 않으면 기본 테스트에서는 MySQL 검증을 건너뜁니다.

## 로컬 4인 브라우저 검증

`pixel-raid-client`를 이 저장소와 같은 상위 폴더에 받습니다. 이 저장소에서 `npm ci` 후 `node scripts/local-online.mjs`를 실행합니다. 로컬 주소와 테스트 JWT 네 개가 터미널에 표시됩니다. 기본 포트 3000이 사용 중이면 `RAID_LOCAL_PORT`로 다른 번호를 지정할 수 있습니다.

Windows에서 `node scripts/test-online.mjs`를 실행하면 Edge의 브라우저 탭 네 개로 로비·전투·보상·재접속을 검증합니다. Edge 경로가 다르면 `RAID_TEST_BROWSER`에 실행 파일 경로를 지정합니다. 사용자 프로필과 실제 RDS 계정은 사용하지 않습니다.
